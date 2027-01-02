// src/app/api/campaigns/[id]/resolve-scene/route.ts
// Resolve the current scene using AI GM
// POST /api/campaigns/:id/resolve-scene

import { recordEvent } from '@/lib/analytics/events'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { UserRole } from '@prisma/client'
import { ErrorResponse } from '@/types/api'
import { getCurrentScene } from '@/lib/game/sceneResolver'
import { enqueueSceneResolution } from '@/lib/game/resolutionQueue'
import { prisma } from '@/lib/prisma'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { handleRouteErrorWithDetails } from '@/lib/api/errors'

// This route validates, checks the payers can cover the work, and
// enqueues. The CHARGE still happens exactly once, when the scene actually
// ends (see end-scene/route.ts) — but the check does not wait that long.
//
// #487: it used to enqueue unconditionally, described as "free". Free to
// the player, not to the deployment: each enqueue runs the full pipeline
// in /api/internal/resolve-job, spending real money, and a zero-balance
// player could repeat that indefinitely because the only refusal lived at
// scene end. The preflight below is the same one end-scene runs; running
// it here too means an unaffordable scene is refused before the spend
// rather than after it.
//
// The long pipeline runs in /api/internal/resolve-job (maxDuration 300).
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id
    const body = await request.json().catch(() => ({}))
    const requestedSceneId = body.sceneId

    console.log('🎬 Scene resolution requested')
    console.log(`Campaign: ${campaignId}`)
    console.log(`User: ${user.userId}`)
    console.log(`Requested scene: ${requestedSceneId || 'current'}`)

    // Rate limit before any DB/AI work — this is the most expensive route
    // in the app (full LLM scene resolution + world turn).
    const rateLimit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit)
    }

    // 1. Verify user is admin of this campaign
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        memberships: {
          select: {
            userId: true,
            role: true
          }
        }
      }
    })

    if (!campaign) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Campaign not found' },
        { status: 404 }
      )
    }

    const userMembership = campaign.memberships.find(m => m.userId === user.userId)
    if (!userMembership || userMembership.role !== UserRole.ADMIN) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Only the campaign host can force-resolve a scene (normal resolution happens automatically once everyone has acted)' },
        { status: 403 }
      )
    }

    // 2. Get target scene (either requested scene or current scene)
    let currentScene
    if (requestedSceneId) {
      currentScene = await prisma.scene.findFirst({
        where: {
          id: requestedSceneId,
          campaignId
        },
        include: {
          playerActions: {
            include: {
              character: true,
              user: true
            }
          }
        }
      })
      if (!currentScene) {
        return NextResponse.json<ErrorResponse>(
          { error: 'Scene not found' },
          { status: 404 }
        )
      }
    } else {
      currentScene = await getCurrentScene(campaignId)
    }

    if (!currentScene) {
      return NextResponse.json<ErrorResponse>(
        { error: 'No active scene to resolve' },
        { status: 400 }
      )
    }

    // Waiting to be answered. Earlier exchanges' actions have been.
    const sceneActions = (currentScene.playerActions ?? []).filter((a: { status: string }) => a.status === 'pending')

    if (sceneActions.length === 0) {
      return NextResponse.json<ErrorResponse>(
        { error: 'No player actions submitted yet. Wait for players to act.' },
        { status: 400 }
      )
    }

    console.log(
      `📝 Scene ${currentScene.sceneNumber} has ${sceneActions.length} action(s)`
    )

    // 3. Balance preflight before the spend (#487). Dynamic import to
    // match end-scene's call site, keeping the billing module off the cold
    // start of routes that never reach it.
    const { preflightSceneBilling } = await import('@/lib/game/resolutionBilling')
    const preflight = await preflightSceneBilling(currentScene.id)
    if (!preflight.ok) {
      await recordEvent('PAYWALL_SHOWN', { userId: user.userId, campaignId, metadata: { at: 'resolve-scene' } })
      return NextResponse.json<ErrorResponse>(
        { error: preflight.error || 'Insufficient balance', details: preflight.details },
        { status: 402 }
      )
    }

    // 4. Enqueue the resolution — the GM + world turn run behind this
    // one call, in the internal worker route's own invocation. The UI
    // follows the scene:resolving / scene:resolved Pusher events; players
    // were already watching those, not this response body.
    console.log('🤖 Enqueueing scene resolution...')
    const { jobId, deduped } = await enqueueSceneResolution(campaignId, currentScene.id, { force: true })

    // 5. Return accepted — resolution completes asynchronously
    return NextResponse.json({
      success: true,
      message: deduped
        ? 'Scene resolution already in progress'
        : 'Scene resolution started — results will appear when MythOS finishes',
      jobId,
      sceneNumber: currentScene.sceneNumber
    }, { status: 202 })
  } catch (error) {
    return handleRouteErrorWithDetails(error, '❌ Scene resolution error', 'Failed to resolve scene')
  }
}
