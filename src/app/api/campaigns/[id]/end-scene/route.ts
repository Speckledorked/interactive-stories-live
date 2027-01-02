// src/app/api/campaigns/[id]/end-scene/route.ts
// End a scene (marks it as RESOLVED)
// POST /api/campaigns/:id/end-scene

import { refuseWhileResting } from '@/lib/api/resting'
import { recordEvent } from '@/lib/analytics/events'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { ErrorResponse } from '@/types/api'
import { prisma } from '@/lib/prisma'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { enqueueSceneResolution } from '@/lib/game/resolutionQueue'
import { endScene } from '@/lib/game/sceneEnding'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { handleRouteErrorWithDetails } from '@/lib/api/errors'

// Nothing here waits for a narration: the last turn runs in the queue.
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id
    const body = await request.json()
    const { sceneId } = body

    console.log('🏁 Scene end requested')
    console.log(`Campaign: ${campaignId}`)
    console.log(`Scene: ${sceneId}`)
    console.log(`User: ${user.userId}`)

    // Rate limit before any DB/AI work — ending a scene can queue one last
    // turn and the world turn (LLM calls).
    const rateLimit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit)
    }

    // 1. Verify user is a member of this campaign. Any member: there is
    // no human GM — every human is a player, and closing out a scene is
    // story pacing that belongs to the whole table, same as start-scene.
    // Everyone who took part shares the bill, whoever ends the scene.
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    // 2. Verify scene exists and belongs to campaign
    const scene = await prisma.scene.findUnique({
      where: { id: sceneId },
      include: {
        playerActions: true
      }
    })

    if (!scene || scene.campaignId !== campaignId) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Scene not found' },
        { status: 404 }
      )
    }

    if (scene.status === 'RESOLVED') {
      return NextResponse.json<ErrorResponse>(
        { error: 'Scene already ended' },
        { status: 400 }
      )
    }

    const { preflightSceneBilling, chargeForSceneResolution } = await import('@/lib/game/resolutionBilling')

    // 3. Somebody has acted and is waiting for their answer, or is being given
    // it now. The last turn is told like any other, in the queue, and the scene
    // closes once it has been. If it cannot be told, the scene stays open.
    const lastTurn = async () => {
      // What this turn will cost is not known until it is told and charged
      // (resolutionBilling.ts), so this is an estimate, to stop an obviously
      // unaffordable one before it is paid for.
      const preflight = await preflightSceneBilling(sceneId)
      if (!preflight.ok) {
        await recordEvent('PAYWALL_SHOWN', { userId: user.userId, campaignId, metadata: { at: 'end-scene' } })
        return NextResponse.json<ErrorResponse>(
          { error: preflight.error || 'Insufficient balance', details: preflight.details },
          { status: 402 }
        )
      }
      const resting = await refuseWhileResting('This scene will wait for you.')
      if (resting) return resting

      await enqueueSceneResolution(campaignId, sceneId, { force: true, ending: true })
      return NextResponse.json({ success: true, ended: false, message: 'The scene closes once its last turn is told' }, { status: 202 })
    }
    const waiting = scene.status === 'RESOLVING' || scene.playerActions.some((a) => a.status === 'pending')
    if (waiting && !scene.isPaused) return await lastTurn()

    // 4. Nothing left to tell. Settle whatever has not been charged yet. Every
    // turn is charged as it resolves, so this is usually nothing. Best-effort:
    // the money is already spent, whether or not the scene closes.
    const charge = await chargeForSceneResolution(campaignId, sceneId)
    if (!charge.ok) {
      console.error('⚠️ Scene ending but metered billing failed:', charge.error, charge.details)
    }

    // Somebody may have acted in the meantime.
    if (!(await endScene(campaignId, sceneId))) return await lastTurn()

    return NextResponse.json({ success: true, ended: true, message: 'Scene ended successfully' })
  } catch (error) {
    return handleRouteErrorWithDetails(error, '❌ End scene error', 'Failed to end scene')
  }
}
