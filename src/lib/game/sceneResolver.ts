// src/lib/game/sceneResolver.ts
// Main scene resolution orchestrator
// This is the heart of the AI GM system

import { played } from './present'
import { randomUUID } from 'crypto'
import { prisma } from '@/lib/prisma'
import { tellAndSave, TIMED_OUT, type Attempt } from './tellTurn'
import { OutOfCreditError } from '@/lib/ai/providerCredit'
import { summarizeWorldUpdates } from './stateUpdater'
import { SceneStatus } from '@prisma/client'
import { ExchangeManager } from './exchange-manager' // Phase 16
import PusherServer from '@/lib/realtime/pusher-server' // For real-time updates
import { recurringHarmForScene, applyRecurringHarm, parseHarmState } from './harm'
import { freeToBegin, standWhereItOpens } from './sceneOpening'
import { reportError } from '@/lib/monitoring'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { campaignChannel } from '@/lib/realtime/channels'
import { bankRealTime } from './realTime'
import { finishTurn, letGoOfTurn, takeUnfinishedTurn, TurnAlreadySaved, type SavedTurn } from './resolvedTurn'
import { runFollowUps } from './turnFollowUps'

// Re-exported for the callers and tests that find them here.
export { appendSummarySegment, applyOrganicCharacterGrowth, fallbackSummaryFromSceneText, isFirstSceneExchange } from './turnFollowUps'

/**
 * Resolve a scene using the AI GM
 * This is the main function that:
 * 1. Gathers world state
 * 2. Calls AI GM
 * 3. Applies updates
 * 4. Marks scene as resolved
 * 
 * @param campaignId - Campaign ID
 * @param sceneId - Scene to resolve
 * @returns Resolution results
 */
export async function resolveScene(campaignId: string, sceneId: string, forceResolve: boolean = false, isSceneEnding: boolean = false): Promise<ResolveResult> {
  console.log('🎬 Starting scene resolution...')
  console.log(`Campaign: ${campaignId}`)
  console.log(`Scene: ${sceneId}`)

  const startedAt = new Date()

  // A turn that was saved by an attempt that then died. It has happened, so
  // it is finished, never told again. Usually it is all there is to do.
  const unfinished = await takeUnfinishedTurn(sceneId, startedAt)
  let finished: ResolveResult | null = null
  if (unfinished) {
    console.log('↩️ Finishing a turn that was already saved')
    finished = await followUp(unfinished)
    const waiting = await prisma.playerAction.count({ where: { sceneId, status: 'pending' } })
    if (waiting === 0) return finished
  }

  // Phase 16: Check exchange readiness
  const exchangeManager = new ExchangeManager(campaignId, sceneId)
  const canResolve = await exchangeManager.canResolveExchange(forceResolve)
  if (finished && !canResolve) return finished

  if (!canResolve && !forceResolve) {
    const summary = await exchangeManager.getExchangeSummary()
    console.warn(`⏸️ Exchange not ready to resolve: ${summary.playersActed}/${summary.totalPlayers} players acted`)
    throw new Error('Not all players have acted in this exchange. GM can force resolve if needed.')
  }

  // 1. Verify scene exists and is ready to resolve
  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    include: { playerActions: true }
  })

  if (!scene) {
    throw new Error('Scene not found')
  }

  // X-Card pause (see lib/safety/safety-service.ts) — enforced here rather
  // than only at the route level since resolveScene has multiple entry
  // points (end-scene route, the async resolution queue worker).
  if (scene.isPaused) {
    throw new Error('Scene is paused for a safety check-in. A GM must resume it before resolution can continue.')
  }

  // Asked to go on without waiting, or to wrap up, with nothing left to answer:
  // the turn that was running when it was asked has answered it.
  if (forceResolve && !scene.playerActions.some((a) => a.status === 'pending')) {
    return finished ?? { success: true }
  }

  // Allow re-resolving a stuck RESOLVING scene
  if (scene.status === 'RESOLVING') {
    console.warn(`⚠️ Scene is already RESOLVING - this might be a stuck scene from a previous failed resolution`)
    // Continue anyway to allow recovery
  } else if (scene.status !== 'AWAITING_ACTIONS') {
    throw new Error(`Scene is not ready to resolve (status: ${scene.status})`)
  }

  if (scene.playerActions.length === 0) {
    throw new Error('No player actions submitted yet')
  }

  // 2. Mark scene as resolving (prevents duplicate resolution)
  await prisma.scene.update({
    where: { id: sceneId },
    data: { status: 'RESOLVING' as SceneStatus }
  })

  console.log('✅ Scene marked as RESOLVING')

  // Wrap everything up to the save in try-catch to ensure status is always reverted on error
  // Add timeout to prevent scenes from being stuck forever
  const RESOLUTION_TIMEOUT_MS = 150 * 1000 // 150 seconds (increased to handle RAG retrieval + AI calls)

  // The limit covers the telling and the save. Losing the race does not stop
  // the work, so an attempt checks this before it saves anything.
  const attempt: Attempt = { startedAt, over: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      attempt.over = true
      reject(new Error(TIMED_OUT))
    }, RESOLUTION_TIMEOUT_MS)
  })

  let saved: SavedTurn
  try {
    saved = await Promise.race([tellAndSave({ campaignId, sceneId, scene, exchangeManager, isSceneEnding, attempt }), tooLong])
  } catch (error) {
    // Somebody else's attempt at this turn got there first, and is seeing to
    // the rest of it.
    if (error instanceof TurnAlreadySaved) {
      console.warn('↩️ This turn was already saved by another attempt')
      await prisma.scene.updateMany({
        where: { id: sceneId, status: 'RESOLVING' }, data: { status: 'AWAITING_ACTIONS' as SceneStatus },
      })
      return { success: true }
    }
    console.error('❌ Scene resolution failed:', error)
    console.error('Error details:', {
      name: error instanceof Error ? error.name : 'Unknown',
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    })
    // Being out of credit is a wait, not a failure: the queue keeps the turn
    // and tells the players so (see saveTurn in resolutionQueue.ts).
    const waiting = error instanceof OutOfCreditError
    if (!waiting) await reportError('scene-resolution-failed', error, { campaignId, sceneId })

    // CRITICAL: Always revert scene status so it can be retried
    try {
      await prisma.scene.update({
        where: { id: sceneId },
        data: { status: 'AWAITING_ACTIONS' as SceneStatus }
      })
      console.log('✅ Scene status reverted to AWAITING_ACTIONS')
    } catch (dbError) {
      console.error('❌ CRITICAL: Failed to revert scene status:', dbError)
      // Try one more time with a fresh prisma client
      try {
        await prisma.scene.update({
          where: { id: sceneId },
          data: { status: 'AWAITING_ACTIONS' as SceneStatus }
        })
        console.log('✅ Scene status reverted on retry')
      } catch (retryError) {
        console.error('❌ CRITICAL: Failed to revert scene status after retry:', retryError)
      }
    }

    // Broadcast failure via Pusher so UI can show error
    try {
      const pusher = waiting ? null : PusherServer()
      if (pusher) {
        await pusher.trigger(campaignChannel(campaignId), 'scene:resolution-failed', {
          sceneId,
          campaignId,
          error: error instanceof Error ? error.message : 'Unknown error',
          errorType: error instanceof Error && error.message.includes('timeout') ? 'TimeoutError' : 'Error'
        })
        console.log('📡 Broadcasted scene:resolution-failed event via Pusher')
      }
    } catch (pusherError) {
      console.error('⚠️ Failed to broadcast Pusher failure event:', pusherError)
    }

    throw error
  } finally {
    clearTimeout(timer)
  }

  return followUp(saved)
}

interface ResolveResult {
  success: true
  sceneText?: string
  updates?: string
  newTurnNumber?: number
}

/** Everything a saved turn sets off. What goes wrong here cannot undo it. */
async function followUp(saved: SavedTurn): Promise<ResolveResult> {
  const { turn } = saved
  try {
    await runFollowUps(saved)
    await finishTurn(saved.id)
  } catch (error) {
    await letGoOfTurn(saved.id).catch((e) => console.error('Failed to let go of a turn:', e))
    throw error
  }
  return {
    success: true,
    sceneText: turn.response.scene_text,
    updates: summarizeWorldUpdates(turn.response),
    newTurnNumber: turn.currentTurn + 1,
  }
}

/**
 * Create a new scene for a campaign
 * This starts the next "chapter" of the story
 * 
 * @param campaignId - Campaign to create scene for
 * @returns New scene object
 */
export async function createNewScene(campaignId: string, characterIds?: string[]) {
  console.log('🎭 Creating new scene...')

  // Get the highest scene number
  const lastScene = await prisma.scene.findFirst({
    where: { campaignId },
    orderBy: { sceneNumber: 'desc' }
  })

  const nextSceneNumber = (lastScene?.sceneNumber || 0) + 1

  // Prepare participants data
  // Left out for an open scene, which anybody can join.
  let participants: { characterIds: string[]; userIds: string[]; scoped: true } | undefined
  let waitingOnUsers: string[] | undefined

  if (characterIds && characterIds.length > 0) {
    // Get user IDs for the characters
    const characters = await prisma.character.findMany({
      where: { id: { in: characterIds } },
      select: { id: true, userId: true }
    })

    const userIds = [...new Set(characters.map(c => c.userId))]

    participants = {
      characterIds,
      userIds,
      // Distinguishes a GM-scoped roster (Character-Focused/split-party —
      // stays closed to everyone else, forever) from an open scene's
      // participants, which starts null and grows as people act (see
      // scene/route.ts). Both end up as the same-shaped
      // {characterIds, userIds} object, so without this flag there was no
      // way to tell "deliberately closed at creation" from "open scene
      // that merely has its first joiner" — every downstream check that
      // reads participants.characterIds treated the two identically,
      // wrongly locking an open scene closed the moment anyone acted.
      scoped: true
    }

    waitingOnUsers = userIds

    console.log(`📋 Scene participants: ${characterIds.length} characters, ${userIds.length} users`)
  }

  // Generate scene intro using AI (imported from worldState.ts) — scoped
  // to this scene's own participants when it has an explicit list (a
  // split-party or Character-Focused scene), so it doesn't introduce
  // characters who aren't actually part of it.
  // The clock keeps running between scenes. Write that down first, so the
  // opening is set at the hour the players were just looking at.
  const clock = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      timeScaleHoursPerRealHour: true,
      worldMeta: { select: { lastRealTimeTickAt: true, hoursBankedSinceLastHeartbeat: true } },
    },
  })
  if (clock?.worldMeta) {
    await bankRealTime(campaignId, clock.worldMeta, clock.timeScaleHoursPerRealHour, new Date())
      .catch((error) => console.error('⚠️  Could not bring the clock up to date (non-critical):', error))
  }

  const { generateNewSceneIntro } = await import('@/lib/ai/worldState')
  // An open scene begins with everybody who is not in one already. Anybody
  // who is can still come along once theirs is over.
  const cast = participants ? characterIds : await freeToBegin(campaignId)
  const named = cast?.length ? cast : undefined
  // Chosen before the row exists so the opening's AI cost is recorded
  // against this scene and billed with its first turn.
  const sceneId = randomUUID()
  if (nextSceneNumber === 1) {
    const { prepareOpeningQuest } = await import('./openingQuest')
    await prepareOpeningQuest(campaignId, characterIds, sceneId)
      .catch((error) => console.error('⚠️  Opening quest failed (non-critical):', error))
  }
  console.log('🤖 Generating scene intro...')
  const opening = await generateNewSceneIntro(campaignId, named, sceneId)
  const sceneIntro = opening.text

  // What's at risk in this scene (#stakes) — a separate, small AI call
  // rather than folded into the intro's free-text output, so a failure or
  // slow response here never risks contaminating the actual opening prose.
  // Best-effort: a failed/null stakes generation just leaves the field
  // unset, same as before this feature existed.
  const { generateSceneStakes } = await import('@/lib/ai/sceneStakes')
  const stakes = await generateSceneStakes(campaignId, sceneIntro, sceneId).catch((error) => {
    console.error('⚠️  Scene stakes generation failed (non-critical):', error)
    return null
  })

  // Create the scene
  const newScene = await prisma.scene.create({
    data: {
      id: sceneId,
      campaignId,
      sceneNumber: nextSceneNumber,
      sceneIntroText: sceneIntro,
      stakes,
      status: 'AWAITING_ACTIONS' as SceneStatus,
      participants,
      waitingOnUsers
    }
  })

  console.log(`✅ Scene ${nextSceneNumber} created`)

  await standWhereItOpens(campaignId, cast, opening)
    .catch((error) => console.error('⚠️  Could not place the characters (non-critical):', error))

  // Recurring condition harm (#88). Bleeding said "1 harm at the start of
  // each scene" from the day it was written and nothing ever applied it —
  // the sheet stated a rule the engine didn't execute. This is where it
  // executes.
  //
  // Best-effort: a failure here must not cost anyone the scene that was
  // just successfully created.
  try {
    await applyRecurringConditionHarm(campaignId, named ?? [], nextSceneNumber)
  } catch (error) {
    console.error('⚠️  Recurring condition harm failed (non-critical):', error)
  }

  return newScene
}

/**
 * Apply every participant's recurring condition harm at the start of a
 * scene (#88).
 *
 * Scoped to the scene's own participants when it has an explicit list, so
 * a split party doesn't bleed characters who aren't in this scene.
 *
 * Capped at RECURRING_HARM_CEILING: this can carry someone to Impaired and
 * hold them there, never to Taken Out. Taken Out is resolved by a
 * server-side recovery roll during scene resolution — a narrated moment
 * with the death-save path behind it — and there is no such moment in the
 * gap before a scene starts.
 */
async function applyRecurringConditionHarm(
  campaignId: string,
  characterIds: string[],
  sceneNumber: number
): Promise<void> {
  const characters = await prisma.character.findMany({
    where: {
      campaignId,
      isAlive: true,
      ...played(campaignId),
      ...(characterIds.length > 0 ? { id: { in: characterIds } } : {}),
    },
    select: { id: true, name: true, harm: true, conditions: true },
  })

  for (const character of characters) {
    const conditions = parseHarmState(character.conditions).conditions
    const recurring = recurringHarmForScene(conditions)
    if (recurring <= 0) continue

    const { newHarm, dealt } = applyRecurringHarm(character.harm, recurring)
    if (dealt <= 0) continue

    await prisma.character.update({ where: { id: character.id }, data: { harm: newHarm } })
    console.log(`🩸 ${character.name} takes ${dealt} harm from ongoing conditions (scene ${sceneNumber}) — now ${newHarm}`)
  }
}

/**
 * Get the current active scene for a campaign
 * Used by frontend to know what scene to show
 */
export async function getCurrentScene(campaignId: string) {
  return prisma.scene.findFirst({
    where: {
      campaignId,
      status: { in: ['AWAITING_ACTIONS', 'RESOLVING'] }
    },
    include: {
      playerActions: {
        include: {
          character: true,
          user: { select: { id: true, email: true } }
        }
      }
    },
    orderBy: { sceneNumber: 'desc' }
  })
}

/**
 * Get recently resolved scenes for display
 */
export async function getRecentScenes(campaignId: string, limit: number = 5) {
  return prisma.scene.findMany({
    where: {
      campaignId,
      status: 'RESOLVED'
    },
    include: {
      playerActions: {
        include: {
          character: { select: { name: true } },
          user: { select: { email: true } }
        }
      }
    },
    orderBy: { sceneNumber: 'desc' },
    take: limit
  })
}

/**
 * Check if a user can trigger scene resolution
 * Only admins can resolve scenes
 */
export async function canUserResolveScene(
  userId: string,
  campaignId: string
): Promise<boolean> {
  const membership = await getCampaignMembership(userId, campaignId)

  return membership?.role === 'ADMIN'
}
