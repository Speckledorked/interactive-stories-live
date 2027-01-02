// src/lib/game/sceneResolver.ts
// Main scene resolution orchestrator
// This is the heart of the AI GM system

import { settleItemsUsed } from './itemsUsed'
import { leaveTheAbsentAlone, whoIsHere } from './reach'
import { keepHarmWithinLimits } from './harmLimits'
import { comeRound } from './sceneCast'
import { played } from './present'
import { randomUUID } from 'crypto'
import { prisma } from '@/lib/prisma'
import { pluralize } from '@/lib/format'
import { callAIGM } from '@/lib/ai/client'
import { OutOfCreditError } from '@/lib/ai/providerCredit'
import { formatInGameDate, type GeneratedCalendar } from './calendar'
import { resolveLegacyCalendar } from './calendarBackfill'
import { buildSceneResolutionRequest } from '@/lib/ai/worldState'
import { applyWorldUpdates, summarizeWorldUpdates, type AppliedWorldUpdates } from './stateUpdater'
import { applySceneProgress, parseSceneProgressState } from './worldUpdaters/sceneProgress'
import { checkMoveVariety } from './moveVariety'
import { SceneStatus, type PlayerAction, type Prisma } from '@prisma/client'
import { ExchangeManager } from './exchange-manager' // Phase 16
import PusherServer from '@/lib/realtime/pusher-server' // For real-time updates
import { recurringHarmForScene, applyRecurringHarm, parseHarmState } from './harm'
import { captureWorldStateSnapshot } from './world-state-tracker'
import { mechanicsUnavailableDetails, type MechanicsUnavailableInput } from '@/lib/game/mechanicsUnavailable'
import { elapsedInGameHours, resolveWorldTurnHours } from './tick/pacing'
import { freeToBegin, standWhereItOpens } from './sceneOpening'
import { hoursTravelled, whereTheyStand } from './travelTime'
import { ensureSurgeCorruptionChanges } from './corruption'
import { ensureCaughtCosts } from './standing'
import { reportError } from '@/lib/monitoring'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { campaignChannel } from '@/lib/realtime/channels'
import { bankRealTime } from './realTime'
import { claimTurn, finishTurn, keepStory, letGoOfTurn, takeUnfinishedTurn, TurnAlreadySaved, type SavedTurn, type TurnStory } from './resolvedTurn'
import { isFirstSceneExchange, runFollowUps } from './turnFollowUps'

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
    saved = await Promise.race([tellAndSave(campaignId, sceneId, scene, exchangeManager, isSceneEnding, attempt), tooLong])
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

const TIMED_OUT = 'Scene resolution timed out after 150 seconds'

interface Attempt {
  startedAt: Date
  /** Out of time. It may still be running, but it must not save. */
  over: boolean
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
 * Asks for the narration, then saves it together with everything it changed.
 * Until the save this touches nothing but the dice, which are kept, so it can
 * fail and be tried again.
 */
async function tellAndSave(
  campaignId: string,
  sceneId: string,
  scene: any,
  exchangeManager: ExchangeManager,
  isSceneEnding: boolean,
  attempt: Attempt
): Promise<SavedTurn> {
  // 2.5. Broadcast resolving status via Pusher so UI updates immediately
  try {
    const pusher = PusherServer()
    if (pusher) {
      await pusher.trigger(campaignChannel(campaignId), 'scene:resolving', {
        sceneId,
        sceneNumber: scene.sceneNumber,
        campaignId,
        message: 'MythOS is resolving your actions. This usually takes 10-30 seconds...'
      })
      console.log('📡 Broadcasted scene:resolving event via Pusher')
    }
  } catch (pusherError) {
    console.error('⚠️ Failed to broadcast Pusher resolving event:', pusherError)
  }

  // 3. Get world meta for turn number
  const worldMeta = await prisma.worldMeta.findUnique({
    where: { campaignId },
    include: { campaign: { select: { id: true, title: true, description: true, universe: true, calendarConfig: true } } }
  })

  if (!worldMeta) {
    throw new Error('WorldMeta not found')
  }

  const currentTurn = (worldMeta as any).currentTurnNumber

  // Every campaign created before the in-fiction calendar existed has a
  // null calendarConfig — lazily backfilled here (the sole WorldMeta/turn
  // writer) rather than via a separate migration script. baseTotalHours
  // may be higher than worldMeta.totalElapsedGameHours if the backfill
  // recovered hours from a legacy "Day N" date string — see
  // calendarBackfill.ts.
  let calendar: GeneratedCalendar
  let baseTotalElapsedGameHours = worldMeta.totalElapsedGameHours
  if (worldMeta.campaign.calendarConfig) {
    calendar = worldMeta.campaign.calendarConfig as unknown as GeneratedCalendar
  } else {
    const backfilled = await resolveLegacyCalendar(worldMeta.campaign, worldMeta)
    calendar = backfilled.calendar
    baseTotalElapsedGameHours = backfilled.totalElapsedGameHours
  }

  // The day this exchange's events happened ON, not the day the DB row
  // for them happens to be inserted — computed from state as of the
  // START of this exchange, before any of this call's own time passage
  // is banked below.
  const inGameDayNumber = Math.floor(baseTotalElapsedGameHours / 24)

  // 4. Build AI request from world state
  console.log('📊 Building AI request...')
  const aiRequest = await buildSceneResolutionRequest(campaignId, sceneId, isSceneEnding)

  // 5. Call AI GM (Phase 15: with enhanced error handling and tracking)
  console.log('🤖 Calling AI GM...')
  const debugMode = process.env.AI_DEBUG_MODE === 'true'
  const aiResponse = await callAIGM(aiRequest, campaignId, sceneId, { debugMode })

  console.log('✅ AI GM responded')
  console.log(`Scene text length: ${aiResponse.scene_text.length}`)
  console.log(`Updates: ${summarizeWorldUpdates(aiResponse)}`)

  // #273: X-Card safety re-check. The `scene` param captured at the top
  // of resolveScene is now stale — the ~150s AI call above is exactly
  // the window an X-Card pull mid-resolution needs to land in for the
  // scene-level check (before the call) to have already passed. Without
  // this, content generated after a pause was requested would still
  // reach every player's screen — the opposite of what an X-Card is for.
  // Fresh read, discard rather than persist/broadcast if it fired.
  const freshScene = await prisma.scene.findUnique({ where: { id: sceneId }, select: { isPaused: true } })
  if (freshScene?.isPaused) {
    throw new Error(
      'Scene resolution was discarded: a safety pause (X-Card) was activated while this resolution was in progress. A GM must resume the scene before resolving again.'
    )
  }

  // 5.5. Capture world state before applying updates (for transparency)
  console.log('📸 Capturing world state snapshot...')
  const beforeSnapshot = await captureWorldStateSnapshot(campaignId)

  // 5.9. Corruption surge backstop: any roll powered by an accepted
  // bargain MUST cost its mark this scene, whether or not the narrator
  // remembered to report corruption_change — inject it if missing.
  const surgedCharacters = (aiRequest.action_mechanics || [])
    .filter(m => m.corruptionSurgeBonus > 0)
    .map(m => ({ characterId: m.characterId, characterName: m.characterName }))
  if (surgedCharacters.length > 0) {
    ensureSurgeCorruptionChanges(aiResponse.world_updates as any, surgedCharacters)
    console.log(`😈 Corruption surge invoked by: ${surgedCharacters.map(c => c.characterName).join(', ')}`)
  }

  ensureCaughtCosts(
    aiResponse.world_updates as any,
    (aiRequest.action_mechanics || []).flatMap((m) =>
      m.lawBroken && m.outcome === 'miss' ? [{ characterId: m.characterId, characterName: m.characterName, lawOf: m.lawBroken }] : []
    )
  )

  const updates = (aiResponse.world_updates ??= {} as typeof aiResponse.world_updates)
  if (updates.pc_changes?.some((c) => c.changes?.inventory_changes?.items_used?.length)) {
    const [carriers, npcs] = await Promise.all([
      prisma.character.findMany({ where: { campaignId }, select: { id: true, name: true, inventory: true } }),
      prisma.nPC.findMany({ where: { campaignId }, select: { id: true, name: true } }),
    ])
    settleItemsUsed(updates, carriers, npcs)
  }
  const turnedAway = updates.pc_changes?.length ? leaveTheAbsentAlone(updates, await whoIsHere(campaignId, scene)) : []
  const harmNotes = keepHarmWithinLimits(
    updates,
    aiRequest.action_mechanics || [],
    aiRequest.world_summary?.characters ?? [],
    (aiRequest.world_summary?.npcs ?? []) as { id: string; name: string; importance?: number }[]
  )

  // 6. Apply world updates to database
  console.log('💾 Applying world updates...')
  // #101 v1.1: aiRequest.world_summary.characters is the scene-participant-
  // scoped roster (scopeCharactersToParticipants), but Scene.participants
  // is an append-only union (actionSubmission.ts's submitPlayerAction only
  // ever adds to it) — so on its own it over-attributes WITNESSED to
  // characters who acted once early in a long scene and have been idle
  // ever since. Narrow further to characters who acted recently: a
  // character counts as "recently present" if they acted within the last
  // RECENT_PRESENCE_EXCHANGE_WINDOW exchanges (current inclusive). A
  // null/legacy exchangeNumber fails CLOSED (treated as turn 0, never
  // "current") — the same `?? 0` idiom exchange-manager.ts already uses
  // for this field, and the safer direction given this is exactly an
  // over-attribution bug.
  const RECENT_PRESENCE_EXCHANGE_WINDOW = 3 // current exchange + 2 prior
  const recentlyActiveCharacterIds = new Set(
    scene.playerActions
      .filter((a: PlayerAction) => (a.exchangeNumber ?? 0) >= scene.currentExchange - RECENT_PRESENCE_EXCHANGE_WINDOW + 1)
      .map((a: PlayerAction) => a.characterId)
  )
  const witnessCharacterIds = (aiRequest.world_summary?.characters || [])
    .map(c => c.id)
    .filter(id => recentlyActiveCharacterIds.has(id))
  const stoodAt = await whereTheyStand(campaignId, (aiRequest.world_summary?.characters || []).map(c => c.id))

  // #232: measured against the PRE-update recent-moves list (what the
  // scene's history actually was going into this exchange), computed
  // before applySceneProgress folds this exchange's own moves in —
  // otherwise a move would always "repeat" against itself.
  const moveVariety = checkMoveVariety(
    (aiResponse as { outcome_echo?: Array<{ character_name_or_id?: string; outcome?: string; move_used?: string }> }).outcome_echo,
    parseSceneProgressState(scene.progressState).recentMoves
  )
  const movesUsedThisExchange: string[] = moveVariety.entries
    .map((e) => e.normalizedMove)
    .filter((m): m is NonNullable<typeof m> => m !== null)

  // What this exchange established and resolved, replacing re-derivation
  // from raw prose (see Scene.progressState in prisma/schema.prisma).
  // Bookkeeping, so a malformed ledger costs the ledger and not the turn.
  let progress: ReturnType<typeof applySceneProgress> | null = null
  try {
    progress = applySceneProgress(
      scene.progressState,
      aiResponse.scene_progress,
      aiRequest.current_exchange_number ?? 0,
      movesUsedThisExchange
    )
  } catch (error) {
    console.error('⚠️  Scene progress ledger update failed (non-critical):', error)
  }

  const existingResolutions = scene.sceneResolutionText ? [scene.sceneResolutionText] : []
  const id = randomUUID()
  const answered = (aiRequest.player_actions ?? []).flatMap((a) => a.action_id ?? [])
  let story: TurnStory | undefined

  const commit = async (tx: Prisma.TransactionClient, applied: AppliedWorldUpdates) => {
    applied.gateRefusals.push(...turnedAway, ...harmNotes)
    await comeRound(tx, (aiRequest.coming_round ?? []).map((c) => c.id))

    // Phase 16: Complete the current exchange and start a new one
    await exchangeManager.completeExchange(answered, tx)
    const next = await exchangeManager.initializeExchange(tx)

    // The scene stays open for the next exchange, unless this was its last
    // and nobody has acted since.
    const over = isSceneEnding && next.actionsThisExchange === 0
    await tx.scene.update({
      where: { id: sceneId },
      data: {
        sceneResolutionText: [...existingResolutions, aiResponse.scene_text].join('\n\n---\n\n'),
        status: (over ? 'RESOLVED' : 'AWAITING_ACTIONS') as SceneStatus,
        progressState: progress ? (progress.progressState as any) : undefined,
      }
    })

    // 8. Increment turn number and update in-game date based on AI time passage
    const timePassage = aiResponse.time_passage || {}

    // hoursThisExchange is the single source of truth for how much in-game
    // time this scene advanced — clamped by elapsedInGameHours (see
    // tick/pacing.ts) so the displayed date and the banked world-turn clock
    // can never desync, and a single scene can't jump either one an
    // absurd amount.
    //
    // Never less than the road they covered: see game/travelTime.ts.
    const hoursThisExchange = Math.max(
      elapsedInGameHours(timePassage),
      timePassage.quicker_because?.trim() ? 0 : await hoursTravelled(campaignId, stoodAt, resolveWorldTurnHours(worldMeta), tx)
    )
    // The durable number is the source of truth — newInGameDate is always
    // recomputed fresh from it, never mutated/reparsed the way the old
    // calculateNewDate did (see calendar.ts's header comment).
    const newTotalElapsedGameHours = baseTotalElapsedGameHours + hoursThisExchange
    const newInGameDate = formatInGameDate(newTotalElapsedGameHours, calendar).display
    const exchangeDuration = hoursThisExchange > 0
      ? (hoursThisExchange >= 24 && hoursThisExchange % 24 === 0
          ? `${hoursThisExchange / 24} ${pluralize(hoursThisExchange / 24, 'day')}`
          : `${hoursThisExchange} ${pluralize(hoursThisExchange, 'hour')}`)
      : null

    // Bank this exchange's in-game time toward the next world turn — the
    // faction/NPC simulation advances with fiction time, not per action
    // (see lib/game/tick/pacing.ts and runWorldTurnIfDue).
    await tx.worldMeta.update({
      where: { id: worldMeta.id },
      data: {
        currentTurnNumber: currentTurn + 1,
        currentInGameDate: newInGameDate,
        totalElapsedGameHours: newTotalElapsedGameHours,
        hoursSinceWorldTurn: { increment: hoursThisExchange },
        // Tracks what play itself has banked since the last heartbeat sweep,
        // so the sweep can top up to real elapsed time instead of stacking
        // on top of active play (see lib/game/cronHeartbeat.ts).
        hoursBankedSinceLastHeartbeat: { increment: hoursThisExchange }
      }
    })

    story = {
      response: aiResponse,
      applied,
      before: beforeSnapshot,
      rolls: aiRequest.action_mechanics || [],
      deathSaves: aiRequest.death_saves,
      diceTrouble: mechanicsUnavailableDetails(aiRequest as MechanicsUnavailableInput),
      moveVariety,
      beats: progress?.newSignificantBeats ?? [],
      actionIds: answered,
      witnessCharacterIds,
      sceneNumber: scene.sceneNumber,
      firstExchange: isFirstSceneExchange(existingResolutions),
      currentTurn,
      simulationTurn: worldMeta.simulationTurn,
      inGameDayNumber,
      inGameDate: newInGameDate,
      hours: hoursThisExchange,
      duration: exchangeDuration,
    }
    await keepStory(tx, id, story)

    // Last, so that running out of time at any point before this undoes it all.
    if (attempt.over) throw new Error(TIMED_OUT)
  }

  await applyWorldUpdates(
    campaignId, aiResponse, currentTurn, true, inGameDayNumber,
    aiRequest.action_mechanics || [], witnessCharacterIds, sceneId,
    {
      claim: (tx) => claimTurn(tx, { id, campaignId, sceneId, exchangeNumber: scene.currentExchange ?? 0, startedAt: attempt.startedAt }),
      commit,
    },
    aiRequest.death_saves
  )
  if (!story) throw new Error('The turn was not saved')
  console.log(`✅ Turn ${currentTurn} saved`)

  return { id, campaignId, sceneId, begun: [], turn: story }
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
  let participants: any = null
  let waitingOnUsers: any = null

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
      participants: participants as any,
      waitingOnUsers: waitingOnUsers as any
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
