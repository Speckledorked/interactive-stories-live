// src/app/api/campaigns/[id]/start-scene/route.ts
// Start a new scene (creates scene intro using AI)
// POST /api/campaigns/:id/start-scene

import { roster } from '@/lib/game/party'
import { played } from '@/lib/game/present'
import { refuseWhileResting } from '@/lib/api/resting'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { ErrorResponse } from '@/types/api'
import { createNewScene } from '@/lib/game/sceneResolver'
import { prisma } from '@/lib/prisma'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { isWorldSeeding, SEEDING_MESSAGE } from '@/lib/lore/seedingGate'
import { recordEvent } from '@/lib/analytics/events'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { handleRouteErrorWithDetails } from '@/lib/api/errors'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id
    const body = await request.json().catch(() => ({}))
    const { characterIds } = body

    console.log('🎭 New scene creation requested')
    console.log(`Campaign: ${campaignId}`)
    console.log(`User: ${user.userId}`)
    console.log(`Participants: ${characterIds?.length || 0} characters`)

    // Rate limit before any DB/AI work — scene intros are an LLM call.
    const rateLimit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit)
    }

    // 1. Verify user is a member of this campaign. Any member, not just
    // the admin: there is no human GM in this product — the AI narrates,
    // every human is a player, and story pacing (starting the next scene)
    // belongs to the whole table. The admin role is reserved for genuine
    // hosting duties (safety settings, bans, lore import, rescue tools).
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    // Play lock: no scenes while a creation-time canon import is still
    // reseeding the world (see lib/lore/seedingGate.ts).
    if (await isWorldSeeding(campaignId)) {
      return NextResponse.json({ error: SEEDING_MESSAGE, worldSeeding: true }, { status: 409 })
    }

    // 2. Validate character IDs if provided
    if (characterIds && Array.isArray(characterIds) && characterIds.length > 0) {
      // Verify all characters belong to this campaign
      const characters = await prisma.character.findMany({
        where: {
          id: { in: characterIds },
          campaignId,
          ...played(campaignId)
        }
      })

      if (characters.length !== characterIds.length) {
        return NextResponse.json<ErrorResponse>(
          { error: 'One or more characters not found or do not belong to this campaign' },
          { status: 400 }
        )
      }

      // Check if any character is already in an active scene
      const activeScenes = await prisma.scene.findMany({
        where: {
          campaignId,
          status: { in: ['AWAITING_ACTIONS', 'RESOLVING'] }
        },
        select: { id: true, sceneNumber: true, participants: true }
      })

      for (const scene of activeScenes) {
        const sceneParticipants = roster(scene).characterIds || []
        const overlap = characterIds.filter((id: string) => sceneParticipants.includes(id))
        if (overlap.length > 0) {
          return NextResponse.json<ErrorResponse>(
            {
              error: 'One or more characters are already in an active scene',
              details: `Scene ${scene.sceneNumber} already has some of these characters`
            },
            { status: 400 }
          )
        }
      }
    }

    // 3. Balance preflight, BEFORE any generation (#487).
    //
    // Billing hooks used to exist only in end-scene, so a player at zero
    // balance could start scenes and run mid-scene exchanges indefinitely;
    // every one of them spent real money, and the refusal arrived only at
    // scene end. Dynamic import to match end-scene's own call site, which
    // keeps the billing module off the cold-start path of routes that
    // never reach it.
    const { preflightSceneStart } = await import('@/lib/game/resolutionBilling')
    const preflight = await preflightSceneStart(characterIds, user.userId)
    if (!preflight.ok) {
      await recordEvent('PAYWALL_SHOWN', { userId: user.userId, campaignId, metadata: { at: 'start-scene' } })
      return NextResponse.json(
        { error: preflight.error || 'Insufficient balance', details: preflight.details },
        { status: 402 }
      )
    }

    const resting = await refuseWhileResting('Your story is safe.')
    if (resting) return resting

    // 4. Create new scene (this generates the intro)
    console.log('🤖 Generating new scene...')
    const newScene = await createNewScene(campaignId, characterIds)

    console.log(`✅ Scene ${newScene.sceneNumber} created`)

    // Funnel: credit every participating player, not just the admin who
    // clicked "start scene" — "reached their first scene" is what this
    // stage means for each of them. Falls back to the requester when the
    // scene opened with no fixed participants yet.
    const participantUserIds: string[] = roster(newScene).userIds || []
    const scenesStartedFor = participantUserIds.length > 0 ? participantUserIds : [user.userId]
    await Promise.all(
      scenesStartedFor.map(uid =>
        recordEvent('SCENE_STARTED', { userId: uid, campaignId, metadata: { sceneNumber: newScene.sceneNumber } })
      )
    )

    return NextResponse.json({
      success: true,
      message: 'New scene created',
      scene: {
        id: newScene.id,
        sceneNumber: newScene.sceneNumber,
        introText: newScene.sceneIntroText,
        status: newScene.status,
        participants: newScene.participants,
        createdAt: newScene.createdAt
      }
    }, { status: 201 })
  } catch (error) {
    return handleRouteErrorWithDetails(error, '❌ Scene creation error', 'Failed to create scene')
  }
}
