// src/lib/game/tellTurn.ts
//
// A turn, up to the moment it is saved: prepare what the narrator needs, have
// it told, hold the telling to the rules, save it with everything it changed.
//
// All of this must succeed. Until the save it touches nothing but the dice,
// which are kept, so it can fail anywhere and be tried again. What a saved
// turn sets off, which may fail, is the list in turnFollowUps.ts.

import { randomUUID } from 'crypto'
import { SceneStatus, type PlayerAction, type Prisma, type Scene } from '@prisma/client'
import { callAIGM, type AIGMRequest } from '@/lib/ai/client'
import { buildSceneResolutionRequest } from '@/lib/ai/worldState'
import type { AIGMResponse } from '@/lib/contract/narration'
import { pluralize } from '@/lib/format'
import { mechanicsUnavailableDetails, type MechanicsUnavailableInput } from '@/lib/game/mechanicsUnavailable'
import { prisma } from '@/lib/prisma'
import { campaignChannel } from '@/lib/realtime/channels'
import PusherServer from '@/lib/realtime/pusher-server'
import { formatInGameDate, type GeneratedCalendar } from './calendar'
import { resolveLegacyCalendar } from './calendarBackfill'
import { ensureSurgeCorruptionChanges } from './corruption'
import type { ExchangeManager } from './exchange-manager'
import { keepHarmWithinLimits } from './harmLimits'
import { settleItemsUsed } from './itemsUsed'
import { checkMoveVariety } from './moveVariety'
import { leaveTheAbsentAlone, whoIsHere } from './reach'
import { claimTurn, keepStory, type SavedTurn, type TurnStory } from './resolvedTurn'
import { comeRound } from './sceneCast'
import { reportSpent } from './spentItems'
import { ensureCaughtCosts } from './standing'
import { applyWorldUpdates, summarizeWorldUpdates, type AppliedWorldUpdates } from './stateUpdater'
import { asJson } from './characterData'
import { sceneTurn } from './turnClock'
import { elapsedInGameHours, resolveWorldTurnHours } from './tick/pacing'
import { hoursTravelled, whereTheyStand } from './travelTime'
import { isFirstSceneExchange } from './turnFollowUps'
import { applySceneProgress, parseSceneProgressState } from './worldUpdaters/sceneProgress'
import { captureWorldStateSnapshot } from './world-state-tracker'

export const TIMED_OUT = 'Scene resolution timed out after 150 seconds'

export interface Attempt {
  startedAt: Date
  /** Out of time. It may still be running, but it must not save. */
  over: boolean
}

export interface TurnToTell {
  campaignId: string
  sceneId: string
  scene: Scene & { playerActions: PlayerAction[] }
  exchangeManager: ExchangeManager
  /** The last turn of its scene. */
  isSceneEnding: boolean
  attempt: Attempt
}

type Prepared = Awaited<ReturnType<typeof prepare>>

export async function tellAndSave(turn: TurnToTell): Promise<SavedTurn> {
  const prepared = await prepare(turn)
  const told = await tell(turn, prepared.request)
  const before = await captureWorldStateSnapshot(turn.campaignId)
  const notes = await holdToTheRules(turn, prepared.request, told)
  return save(turn, prepared, told, before, notes)
}

/** Everything known before a word is written. */
async function prepare({ campaignId, sceneId, scene, isSceneEnding }: TurnToTell) {
  // Broadcast resolving status via Pusher so UI updates immediately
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

  // Get world meta for turn number
  const worldMeta = await prisma.worldMeta.findUnique({
    where: { campaignId },
    include: { campaign: { select: { id: true, title: true, description: true, universe: true, calendarConfig: true } } }
  })

  if (!worldMeta) {
    throw new Error('WorldMeta not found')
  }

  const currentTurn = sceneTurn(worldMeta.currentTurnNumber)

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

  // Build AI request from world state
  console.log('📊 Building AI request...')
  const aiRequest = await buildSceneResolutionRequest(campaignId, sceneId, isSceneEnding)

  return { worldMeta, currentTurn, calendar, baseTotalElapsedGameHours, inGameDayNumber, request: aiRequest }
}

/** The narrator's answer, unless somebody paused the scene while it was written. */
async function tell({ campaignId, sceneId }: TurnToTell, aiRequest: AIGMRequest): Promise<AIGMResponse> {
  // Call AI GM (Phase 15: with enhanced error handling and tracking)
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
  return aiResponse
}

/** What the engine settles whatever the telling says. Changes `aiResponse`, and
 *  returns what it turned away or brought back, for the players. */
async function holdToTheRules({ campaignId, sceneId, scene }: TurnToTell, aiRequest: AIGMRequest, aiResponse: AIGMResponse): Promise<string[]> {
  // Corruption surge backstop: any roll powered by an accepted
  // bargain MUST cost its mark this scene, whether or not the narrator
  // remembered to report corruption_change — inject it if missing.
  const surgedCharacters = (aiRequest.action_mechanics || [])
    .filter(m => m.corruptionSurgeBonus > 0)
    .map(m => ({ characterId: m.characterId, characterName: m.characterName }))
  if (surgedCharacters.length > 0) {
    ensureSurgeCorruptionChanges(aiResponse.world_updates, surgedCharacters)
    console.log(`😈 Corruption surge invoked by: ${surgedCharacters.map(c => c.characterName).join(', ')}`)
  }

  ensureCaughtCosts(
    aiResponse.world_updates,
    (aiRequest.action_mechanics || []).flatMap((m) =>
      m.lawBroken && m.outcome === 'miss' ? [{ characterId: m.characterId, characterName: m.characterName, lawOf: m.lawBroken }] : []
    )
  )

  const updates = (aiResponse.world_updates ??= {} as typeof aiResponse.world_updates)
  const carriers = await prisma.character.findMany({ where: { campaignId }, select: { id: true, name: true, inventory: true, equipment: true } })
  await reportSpent(campaignId, sceneId, aiResponse, aiRequest.player_actions ?? [], carriers)
  if (updates.pc_changes?.some((c) => c.changes?.inventory_changes?.items_used?.length)) {
    settleItemsUsed(updates, carriers, await prisma.nPC.findMany({ where: { campaignId }, select: { id: true, name: true } }))
  }
  const turnedAway = updates.pc_changes?.length ? leaveTheAbsentAlone(updates, await whoIsHere(campaignId, scene)) : []
  const harmNotes = keepHarmWithinLimits(
    updates,
    aiRequest.action_mechanics || [],
    aiRequest.world_summary?.characters ?? [],
    (aiRequest.world_summary?.npcs ?? []) as { id: string; name: string; importance?: number }[]
  )
  return [...turnedAway, ...harmNotes]
}

/** Who was there to see it. */
function whoSaw({ scene }: TurnToTell, aiRequest: AIGMRequest): string[] {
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
  return (aiRequest.world_summary?.characters || [])
    .map(c => c.id)
    .filter(id => recentlyActiveCharacterIds.has(id))
}

/** One transaction: the turn's changes, its words, the end of its exchange and
 *  the clock. All of it, or none. */
async function save(
  turn: TurnToTell,
  { worldMeta, currentTurn, calendar, baseTotalElapsedGameHours, inGameDayNumber, request: aiRequest }: Prepared,
  aiResponse: AIGMResponse,
  before: TurnStory['before'],
  notes: string[]
): Promise<SavedTurn> {
  const { campaignId, sceneId, scene, exchangeManager, isSceneEnding, attempt } = turn
  const witnessCharacterIds = whoSaw(turn, aiRequest)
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
    applied.gateRefusals.push(...notes)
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
        progressState: progress ? asJson(progress.progressState) : undefined,
      }
    })

    // Increment turn number and update in-game date based on AI time passage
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
      before,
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

  console.log('💾 Applying world updates...')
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
