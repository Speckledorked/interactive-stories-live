// src/lib/game/turnFollowUps.ts
// Everything a turn sets off once it has been saved (#635).
//
// By the time any of this runs, what the turn did to the world, the words it
// was told in and the clock are all committed together (resolvedTurn.ts). So
// nothing here can undo a turn or cause one to be told again: a step that
// fails is logged, and the next one runs.

import type { Prisma } from '@prisma/client'
import type { AIGMResponse } from '@/lib/contract/narration'
import { giveVoices } from '@/lib/ai/npcVoices'
import { prisma } from '@/lib/prisma'
import { truncateWithEllipsis } from '@/lib/format'
import { recordWorldChanges } from './stateUpdater'
import { enrichStubNPCs, enrichStubFactions } from './stubEnrichment'
import { CampaignHealthMonitor } from './campaign-health'
import { needsIntervention } from './campaignHealthBands'
import PusherServer from '@/lib/realtime/pusher-server'
import { asJson, dataOf } from './characterData'
import { accrueNaturalRecovery, appendConditionHistory, backOnTheirFeet, parseHarmState } from './harm'
import { mendInjuries } from './injuries'
import {
  computeOrganicGrowth,
  applyOrganicGrowth,
  recordStatUsage,
  createAdvancementLog,
  logStatIncrease,
  logPerkGained,
  logMoveLearned,
  buildMoveFromAI,
  buildPerkFromAI,
  type RecentAction,
  type StatUsage,
  type AdvancementLog
} from './advancement'
import {
  detectWorldStateChanges,
  storeWorldStateChanges,
  createCharacterProgressionNotifications
} from './world-state-tracker'
import { createSceneMemory } from '@/lib/ai/memoryCreation'
import { extractAndApplyConsequences } from './consequences'
import { formatRollReceipt } from './resolution'
import { formatDeathSave } from './deathSaves'
import { hearOfDeaths } from './deathNews'
import { learnPlaces } from './placeKnowledge'
import { aggregateInventoryItems, describeAggregatedItem } from './itemRegistry'
import { reportError } from '@/lib/monitoring'
import { checkAndCreateMilestone } from './campaignMilestone'
import { sceneTurn, simTurn } from './turnClock'
import { currentSimulationTurn } from './tick/simulationClock'
import {
  buildNpcWikiSummary,
  buildFactionWikiSummary,
  buildClockWikiSummary,
  buildLocationWikiSummary,
  buildQuestWikiSummary,
  buildItemWikiSummary,
} from '@/lib/wiki/entitySummaries'
import { campaignChannel } from '@/lib/realtime/channels'
import { beginStep, type SavedTurn } from './resolvedTurn'

interface Step {
  name: string
  /** Losing this one costs a player something, so somebody is told. */
  matters?: true
  run(saved: SavedTurn): Promise<void>
}

/**
 * In order. Each is marked as begun before it runs, so a turn picked up after
 * a crash never does one twice: the step that was interrupted is given up on,
 * and the ones after it still happen.
 */
const STEPS: Step[] = [
  { name: 'events', matters: true, run: tellWhatChanged },
  { name: 'places', run: learnOfPlaces },
  { name: 'deaths', run: learnOfDeaths },
  { name: 'beats', run: recordBeats },
  { name: 'newcomers', run: fleshOutNewcomers },
  { name: 'consequences', run: drawConsequences },
  { name: 'growth', matters: true, run: grow },
  { name: 'changes', matters: true, run: trackChanges },
  { name: 'broadcast', run: announce },
  { name: 'map', run: drawMap },
  { name: 'picture', run: paintScene },
  { name: 'quest-giver', run: paintQuestGiver },
  { name: 'wiki', run: updateWiki },
  { name: 'recovery', matters: true, run: mend },
  { name: 'log', matters: true, run: writeLog },
  { name: 'memory', matters: true, run: remember },
  { name: 'health', run: checkHealth },
]

/** Runs whatever a saved turn has not begun yet. Only a database that cannot
 *  be reached stops it, and then the turn is picked up again. */
export async function runFollowUps(saved: SavedTurn): Promise<void> {
  for (const step of STEPS) {
    if (saved.begun.includes(step.name)) continue
    await beginStep(saved.id, step.name)
    try {
      await step.run(saved)
    } catch (error) {
      console.error(`⚠️  ${step.name} failed after a turn was saved (non-critical):`, error)
      if (step.matters) {
        await reportError('turn-follow-up-failed', error, { step: step.name, campaignId: saved.campaignId, sceneId: saved.sceneId })
      }
    }
  }
}

async function tellWhatChanged({ campaignId, turn }: SavedTurn): Promise<void> {
  await recordWorldChanges(campaignId, turn.applied, true, turn.witnessCharacterIds)
}

/** What the characters just saw and were told of the world's places. */
async function learnOfPlaces({ campaignId, turn }: SavedTurn): Promise<void> {
  await learnPlaces(prisma, campaignId, simTurn(turn.simulationTurn), {
    text: turn.response.scene_text || '', characterIds: turn.witnessCharacterIds,
  })
}

async function learnOfDeaths({ campaignId, turn }: SavedTurn): Promise<void> {
  await hearOfDeaths(campaignId, simTurn(turn.simulationTurn), turn.response.scene_text || '', turn.witnessCharacterIds)
}

async function recordBeats({ campaignId, turn }: SavedTurn): Promise<void> {
  if (turn.beats.length === 0) return
  // Significant beats become real history — the same story log/wiki
  // surface any other notable timeline event reaches, not a new
  // player-facing concept. isOffscreen: false because this happened in
  // a scene the party was actually in, unlike a background tick event.
  // #437: a NINTH cross-clock site, found by dumping what the
  // turnClockConvention guard matches. `currentTurn` in this file is
  // the SCENE counter, and TimelineEvent.turnNumber is a sim-clock
  // column — the same name means the simulation turn in worldTurn.ts,
  // which is exactly why a name is not a unit.
  const beatTurn = simTurn(await currentSimulationTurn(campaignId))
  for (const beatText of turn.beats) {
    await prisma.timelineEvent.create({
      data: {
        campaignId,
        turnNumber: beatTurn,
        title: truncateWithEllipsis(beatText, 80),
        summaryPublic: beatText,
        summaryGM: beatText,
        isOffscreen: false,
        visibility: 'PUBLIC',
        inGameDayNumber: turn.inGameDayNumber
      }
    })
  }
}

/** Fills in people and factions the scene made up. Not waited for. */
async function fleshOutNewcomers({ campaignId, turn }: SavedTurn): Promise<void> {
  enrichStubNPCs(campaignId, turn.response.scene_text).catch(err =>
    console.warn('NPC enrichment error (ignored):', err)
  )
  enrichStubFactions(campaignId, turn.response.scene_text).catch(err =>
    console.warn('Faction enrichment error (ignored):', err)
  )
  giveVoices(campaignId, turn.response.scene_text).catch(err =>
    console.warn('NPC voices error (ignored):', err)
  )
}

const STEP_TIMEOUT_MS = 20 * 1000

/** Gives up waiting after a while, so one slow call cannot hold a turn. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timeout`)), STEP_TIMEOUT_MS)
  })
  try {
    return await Promise.race([work, tooLong])
  } finally {
    clearTimeout(timer)
  }
}

/** What the players did, as the people and factions it touched will hold it. */
async function drawConsequences({ campaignId, turn }: SavedTurn): Promise<void> {
  await within(extractAndApplyConsequences(campaignId, turn.currentTurn + 1, turn.response.scene_text), 'Consequence extraction')
}

async function grow({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  await applyOrganicCharacterGrowth(campaignId, sceneId, turn.response, turn.actionIds)
}

/** What the turn changed, for the panel that shows it and for the players. */
async function trackChanges({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  const { response, sceneNumber } = turn
  const worldStateChanges = await detectWorldStateChanges(campaignId, turn.before)

  // Roll receipts: the mechanics stay out of the prose on purpose, so
  // the opt-in transparency panel is the one place a player can verify
  // what was rolled and why the scene went the way it did.
  for (const m of turn.rolls) {
    worldStateChanges.push({
      category: 'roll',
      type: 'rolled',
      entityName: m.characterName,
      details: formatRollReceipt(m),
      impact: m.outcome === 'miss' ? 'major' : m.outcome === 'weakHit' ? 'moderate' : 'minor'
    })
  }

  for (const s of turn.deathSaves ?? []) {
    worldStateChanges.push({ category: 'roll', type: 'rolled', entityName: s.characterName, details: formatDeathSave(s), impact: 'major' })
  }

  // A pc_changes entry whose character_name_or_id never matched anyone on
  // the roster gets its whole update (harm, conditions, knowledge,
  // everything) silently dropped in applyCharacterChanges — this used to
  // be a server-log-only console.warn. Surfacing it here means an admin
  // (or a curious player) can actually see it happened, in the same panel
  // that already shows roll receipts, instead of it only ever appearing
  // in a log nobody reads.
  for (const name of turn.applied.unresolvedCharacterNames) {
    worldStateChanges.push({
      category: 'character',
      type: 'failed',
      entityName: name,
      details: `MythOS reported an update for "${name}" but couldn't match that name to a character in this campaign — the update was skipped entirely.`,
      impact: 'major'
    })
  }

  // A rules refusal: the narration described something state declined to
  // honour — most often a purchase the character could not afford. Same
  // prominent mechanism as the unresolved names above, and for the same
  // reason: the prose says the coin changed hands, and it did not. Without
  // this the player reads a completed purchase and a balance that never
  // moved, with nothing connecting the two.
  for (const refusal of turn.applied.gateRefusals) {
    worldStateChanges.push({
      category: 'consequence',
      type: 'failed',
      entityName: 'Refused by the rules',
      details: refusal,
      impact: 'major'
    })
  }

  // #200: the dice engine (resolveActionMechanics, via
  // sceneResolutionRequest.ts) failed open to freeform narration this
  // exchange — missing OPENAI_API_KEY, an OpenAI outage, or an
  // unexpected error. That used to be indistinguishable from "nothing
  // needed rolling" (both produced an empty action_mechanics array) and
  // surfaced nowhere but a server log. Same prominent, non-collapsed
  // mechanism as unresolvedCharacterNames above — this is exactly the
  // kind of "something silently didn't happen" case that mechanism
  // exists for, not the collapsed-by-default measurement-only panels
  // (adherence/moveVariety) below.
  if (turn.diceTrouble) {
    worldStateChanges.push({
      category: 'consequence',
      type: 'failed',
      entityName: 'Dice Mechanics',
      details: turn.diceTrouble,
      impact: 'major'
    })
  }

  // #91: the server-side outcome-adherence check (client.ts's
  // checkOutcomeAdherence call) already ran during callAIGM above and fed
  // a campaign-wide admin metric — this is what makes that same result
  // reach the player, in the same panel that already shows dice receipts.
  await storeWorldStateChanges(sceneId, worldStateChanges, response._outcomeAdherence, turn.moveVariety)
  console.log(`✅ Tracked ${worldStateChanges.length} world state changes`)

  // 6.7. Create notifications for character progression
  const characterChanges = worldStateChanges.filter(c => c.category === 'character')
  for (const change of characterChanges) {
    // Find the character ID from the name
    const character = await prisma.character.findFirst({
      where: {
        campaignId,
        name: change.entityName
      }
    })
    if (character) {
      await createCharacterProgressionNotifications(
        campaignId,
        character.id,
        [change],
        sceneNumber
      )
    }
  }
  console.log(`✅ Created ${characterChanges.length} progression notifications`)
}

async function announce({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  await PusherServer()?.trigger(campaignChannel(campaignId), 'scene:resolved', {
    sceneId,
    sceneNumber: turn.sceneNumber,
    campaignId,
    resolutionPreview: truncateWithEllipsis(turn.response.scene_text, 200)
  })
}

async function drawMap({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  const { response } = turn
  // 7.5. Enqueue map visualization generation from scene description —
  // only on a scene's FIRST exchange. A scene can resolve several
  // exchanges before the party moves on ("Keep scene active for
  // continuous play"), and the map doesn't need to be re-derived from
  // scratch on every single one — it was previously called here on
  // every exchange regardless, which burned an AI call and a batch of
  // zone/token writes on every action, not just when a genuinely new
  // scene actually started.
  // Gated on the per-campaign opt-in as well as the first-exchange check:
  // this is a second AI call plus a batch of zone/token writes per
  // qualifying scene, which is real recurring cost for a feature many
  // campaigns never look at (#9/#59).
  //
  // #291: this used to run synchronously here via a 30s Promise.race,
  // architecturally inconsistent with scene illustration/hero-image
  // generation (both already run off the request path in their own
  // async job — see imageGenQueue.ts). Now mirrors that same pattern:
  // deliberately NOT awaited to completion — only the job being CREATED
  // and its worker KICKED (a few seconds at most). The actual analysis
  // call and zone/token writes run in their own separate invocation
  // (/api/internal/generate-map), so an optional, potentially slow map
  // step can never extend how long a scene resolution itself takes.

  const mapSettings = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { mapGenerationEnabled: true }
  })

  if (!mapSettings?.mapGenerationEnabled) {
    console.log('🗺️  Skipping map generation — disabled for this campaign')
  } else if (!turn.firstExchange) {
    console.log('🗺️  Skipping map generation — scene already has a map from its first exchange')
  } else {
    // Get the active map for the campaign (if any) — generateMapFromScene
    // reuses/replaces it rather than always creating a fresh one.
    const activeMap = await prisma.map.findFirst({
      where: {
        campaignId,
        isActive: true
      },
      select: { id: true }
    })

    const { enqueueMapGeneration } = await import('./mapGenQueue')
    await enqueueMapGeneration(campaignId, sceneId, response.scene_text, activeMap?.id)
    console.log('🗺️  Map generation enqueued')
  }
}

async function paintScene({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  const { response } = turn
  // 7.5.5. Enqueue scene illustration (#96) — one image per SCENE, not
  // per exchange, same isFirstSceneExchange gate map generation uses
  // directly above, and the same per-campaign opt-in reasoning
  // (sceneImageGenerationEnabled mirrors mapGenerationEnabled: real
  // recurring cost many campaigns won't want by default).
  //
  // Deliberately NOT awaited to completion the way map generation is —
  // this only awaits the job being CREATED and its worker KICKED (a few
  // seconds at most; see imageGenQueue.ts's kickImageJob), never the
  // actual image generation. That work runs in its own separate
  // invocation (/api/internal/generate-scene-image), the whole reason
  // this is a job queue and not an inline call: an optional, potentially
  // slow illustration step must never be able to extend how long a
  // scene resolution itself takes, even bounded by a timeout the way
  // map generation's Promise.race is.
  const imageSettings = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { sceneImageGenerationEnabled: true }
  })

  if (!imageSettings?.sceneImageGenerationEnabled) {
    console.log('🖼️  Skipping scene image generation — disabled for this campaign')
  } else if (!turn.firstExchange) {
    console.log('🖼️  Skipping scene image generation — scene already has one from its first exchange')
  } else {
    const { buildScenePrompt } = await import('../ai/imageGeneration')
    const { enqueueSceneImageGeneration } = await import('./imageGenQueue')
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId }, select: { sceneIntroText: true } })
    // Only ever a scene's first turn, so what this turn told is all of it.
    const prompt = buildScenePrompt({
      sceneIntroText: scene.sceneIntroText,
      sceneResolutionText: response.scene_text,
    })
    await enqueueSceneImageGeneration(campaignId, sceneId, prompt)
    console.log('🖼️  Scene image generation enqueued')
  }
}

/** The overview shows who gave the current quest, so they need a face. */
async function paintQuestGiver({ campaignId }: SavedTurn): Promise<void> {
  const { paintCurrentQuestGiver } = await import('./portraits')
  await paintCurrentQuestGiver(campaignId)
}

async function updateWiki({ campaignId, turn }: SavedTurn): Promise<void> {
  await updateWikiEntries(campaignId, turn.currentTurn, turn.response)
}

/**
 * Bodies mend as in-game time passes, the same hours that moved the calendar.
 * Fiction stays the fast path (harm_healing, medical_attention); this is the
 * slow one, and before it existed a character could carry a wound across
 * in-game weeks and arrive exactly as hurt.
 */
async function mend({ campaignId, turn }: SavedTurn): Promise<void> {
  if (turn.hours > 0) await applyNaturalRecovery(campaignId, turn.hours, turn.currentTurn)
}

async function writeLog({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  await generateCampaignLog(
    campaignId,
    sceneId,
    turn.currentTurn + 1,
    turn.response.scene_text,
    turn.response.scene_summary,
    turn.response.world_updates?.new_timeline_events,
    turn.inGameDate,
    turn.duration,
    turn.inGameDayNumber
  )
}

async function remember({ campaignId, sceneId, turn }: SavedTurn): Promise<void> {
  const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } })
  // #437: CampaignMemory.turnNumber is a sim-clock column. A memory stamped
  // with the SCENE counter was bucketed and aged against a unit it was never
  // measured in.
  const turnNumber = simTurn(await currentSimulationTurn(campaignId))
  await within(createSceneMemory(
    { ...scene, sceneResolutionText: turn.response.scene_text },
    { turnNumber },
    turn.response,
    { npcIds: turn.applied.involvedNpcIds, factionIds: turn.applied.involvedFactionIds },
    turn.deathSaves
  ), 'Memory creation')
}

async function checkHealth({ campaignId, turn }: SavedTurn): Promise<void> {
  // Phase 15.4: Check campaign health periodically
  if (turn.currentTurn % 5 === 0) { // Check every 5 scenes
    console.log('🏥 Running campaign health check...')
    const healthMonitor = new CampaignHealthMonitor(campaignId)
    const health = await healthMonitor.calculateHealth()
    await healthMonitor.recordHealthCheck(health)

    // Three bands, not two. "Not healthy" is a high bar (>= 70 and zero
    // issues), so it fires for a campaign with one minor rough edge —
    // which made the warning easy to ignore and hid the campaigns that
    // are genuinely in trouble. needsIntervention is the low bar, and
    // it's the same rule the health endpoint and the admin panel read.
    if (needsIntervention(health)) {
      console.warn(`🚨 Campaign needs intervention (${health.score}/100):`)
      health.issues.forEach(issue => console.warn(`  - ${issue}`))
      console.warn('💡 Recommendations:')
      health.recommendations.forEach(rec => console.warn(`  - ${rec}`))
    } else if (!health.isHealthy) {
      console.log(`🩺 Campaign health: ${health.score}/100 — ${health.issues.length} issue(s)`)
    } else {
      console.log(`✅ Campaign health: ${health.score}/100`)
    }
  }
}

/**
 * Apply organic character growth after scene resolution
 * This processes:
 * 1. AI-suggested organic_advancement from the response
 * 2. System-computed growth based on action patterns
 */
export async function applyOrganicCharacterGrowth(
  campaignId: string,
  sceneId: string,
  aiResponse: Pick<AIGMResponse, 'world_updates'>,
  /** The actions this turn answered. Left out, whatever is still pending. */
  actionIds?: string[]
): Promise<void> {
  // Get all characters who acted in this scene
  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    include: {
      playerActions: {
        include: {
          character: true
        }
      }
    }
  })

  if (!scene || scene.playerActions.length === 0) {
    console.log('  No player actions to process')
    return
  }

  // Only THIS exchange's actions. By the time this runs the exchange is over
  // and its actions are 'resolved', so the turn says which were its own.
  // Without this filter, every earlier exchange's rolls in a long-running
  // scene would be re-counted into statUsage on each new resolution,
  // inflating growth quadratically.
  const currentExchangeActions = scene.playerActions.filter(a => actionIds ? actionIds.includes(a.id) : a.status === 'pending')
  if (currentExchangeActions.length === 0) {
    console.log('  No actions this exchange')
    return
  }

  // Group actions by character
  const actionsByCharacter = new Map<string, typeof currentExchangeActions>()
  for (const action of currentExchangeActions) {
    const charId = action.characterId
    if (!actionsByCharacter.has(charId)) {
      actionsByCharacter.set(charId, [])
    }
    actionsByCharacter.get(charId)!.push(action)
  }

  // Process each character
  for (const [characterId, actions] of actionsByCharacter.entries()) {
    const character = actions[0].character

    // Build recent action summary (for stat usage tracking only — perks
    // and moves are AI-authored, not inferred from action text here)
    const recentActions: RecentAction[] = actions.map(action => ({
      actionId: action.id,
      statUsed: rollOf(action)?.stat ?? null,
      outcome: inferOutcomeFromAction(action)
    }))

    // Update stat usage
    let updatedStatUsage: StatUsage = dataOf(character, 'statUsage') ?? {}
    for (const action of recentActions) {
      if (action.statUsed && action.outcome) {
        updatedStatUsage = recordStatUsage(updatedStatUsage, action.statUsed, action.outcome)
      }
    }

    // Turn number gates both stat-growth cooldown (computeOrganicGrowth)
    // and advancement log entries — fetched once, up front, for both.
    const worldMeta = await prisma.worldMeta.findUnique({
      where: { campaignId }
    })
    const turnNumber = worldMeta?.currentTurnNumber ?? 0

    // Compute system-based growth suggestions (stat increases only)
    const systemGrowth = computeOrganicGrowth(character, turnNumber)

    // Check if AI suggested growth for this character
    const aiGrowth = aiResponse.world_updates?.organic_advancement?.find(
      (adv) => adv.character_id === characterId
    )

    // Merge AI and system suggestions. AI-reported perks/moves arrive as
    // bare {name, description/trigger, ...} — buildPerkFromAI/
    // buildMoveFromAI derive a stable id from the name so the same
    // conceptual perk/move dedupes across scenes even if the AI phrases it
    // slightly differently each time.
    const mergedGrowth = {
      // Stats grow from what a character does, never on the narrator's word.
      statIncreases: systemGrowth.statIncreases || [],
      newPerks: (aiGrowth?.new_perks || []).map(buildPerkFromAI),
      newMoves: [
        ...(systemGrowth.newMoves || []),
        ...((aiGrowth?.new_moves || []).map(buildMoveFromAI))
      ]
    }

    // Apply growth if there are any changes
    if (
      mergedGrowth.statIncreases.length > 0 ||
      mergedGrowth.newPerks.length > 0 ||
      mergedGrowth.newMoves.length > 0
    ) {
      const applied = applyOrganicGrowth(character, mergedGrowth, turnNumber)

      // Get or create advancement log
      let advancementLog: AdvancementLog = dataOf(character, 'advancementLog') || createAdvancementLog()

      // Log all stat increases, and stamp lastGrowthTurn on each one that
      // actually applied so computeOrganicGrowth's arc-cooldown gate has
      // something to check next time (see advancement.ts StatUsage).
      const oldStats = (character.stats as Record<string, number>) || {}
      for (const statIncrease of mergedGrowth.statIncreases) {
        const oldValue = oldStats[statIncrease.statKey] || 0
        const newValue = applied.updatedStats[statIncrease.statKey] || 0
        if (newValue !== oldValue) {
          advancementLog = logStatIncrease(
            advancementLog,
            statIncrease.statKey,
            oldValue,
            newValue,
            statIncrease.reason,
            turnNumber,
            sceneId
          )
          if (updatedStatUsage && updatedStatUsage[statIncrease.statKey]) {
            updatedStatUsage[statIncrease.statKey].lastGrowthTurn = turnNumber
          }
        }
      }

      // Log only perks that genuinely landed — a duplicate re-report or one
      // refused by the per-arc grant budget must not write a "gained" entry
      // (it would inflate totalPerksGained and, worse, consume the same arc
      // budget countGrantsInArc reads back from this log).
      for (const perk of applied.grantedPerks) {
        advancementLog = logPerkGained(
          advancementLog,
          perk.id,
          perk.name,
          `Earned through play`,
          turnNumber,
          sceneId
        )
      }

      // Log only abilities that genuinely landed — same reasoning as perks.
      for (const move of applied.grantedMoves) {
        advancementLog = logMoveLearned(
          advancementLog,
          move.id,
          move.name,
          `Demonstrated mastery`,
          turnNumber,
          sceneId
        )
      }

      // #214: this write reads `character` from a snapshot taken earlier
      // (via the scene's playerActions include, at the top of this
      // function) and runs outside the pc_changes transaction, with no
      // lock. Two overlapping scene resolutions for the same character
      // could both compute their growth off the same stale advancementLog,
      // both see arc budget available, and the second blind write would
      // clobber the first — exceeding MAX_PERKS_PER_ARC/MAX_MOVES_PER_ARC
      // or losing a grant entirely. Guarding on the exact advancementVersion
      // this call read (with an atomic increment) means only the write that
      // still finds that version wins; the loser's growth for this call is
      // skipped rather than silently overwriting or double-granting.
      const result = await prisma.character.updateMany({
        where: { id: characterId, advancementVersion: character.advancementVersion },
        data: {
          statUsage: updatedStatUsage,
          stats: applied.updatedStats,
          perks: asJson(applied.updatedPerks),
          moves: asJson(applied.updatedMoves),
          advancementLog: asJson(advancementLog),
          advancementVersion: { increment: 1 }
        }
      })

      if (result.count === 0) {
        console.warn(`  ⚠️ ${character.name}: advancement state changed underneath this write (raced with another resolution) — skipping this growth application`)
      } else {
        console.log(`  ✅ Applied growth to ${character.name}`)
      }
    } else {
      // Just update stat usage — same guard, for the same reason: a blind
      // update here could otherwise silently drop another concurrent
      // resolution's statUsage tracking.
      const result = await prisma.character.updateMany({
        where: { id: characterId, advancementVersion: character.advancementVersion },
        data: {
          statUsage: updatedStatUsage,
          advancementVersion: { increment: 1 }
        }
      })
      if (result.count === 0) {
        console.warn(`  ⚠️ ${character.name}: advancement state changed underneath this write (raced with another resolution) — skipping stat usage update`)
      }
    }
  }
}

/** What the dice said of an action. Null when none were rolled. */
const rollOf = (action: { rollResult: Prisma.JsonValue }) =>
  action.rollResult as unknown as { stat?: string; outcome?: string } | null

/**
 * Infer outcome from action
 * In production, this would be stored with dice rolls
 */
function inferOutcomeFromAction(action: { rollResult: Prisma.JsonValue }): 'success' | 'mixed' | 'failure' | undefined {
  // Check if there's a rollResult
  const result = rollOf(action)
  if (result) {
    if (result.outcome === 'strongHit') return 'success'
    if (result.outcome === 'weakHit') return 'mixed'
    if (result.outcome === 'miss') return 'failure'
  }

  // Default: assume mixed success if no roll data
  return 'mixed'
}

// A scene stays open across several exchanges ("Keep scene active for
// continuous play" above) - the log entry for it should read as one
// growing recap of the scene, not restart from scratch each exchange.
// Bounded by sentence count (not raw chars) so a very long-running scene
// doesn't grow the row forever, and so the cap can never land mid-sentence
// the way the old truncation bug did - it drops the OLDEST complete
// sentences first, keeping the most recent context.
const MAX_SUMMARY_SENTENCES_PER_SCENE = 10
const MAX_HIGHLIGHTS_PER_SCENE = 8

export function appendSummarySegment(existingSummary: string, newSegment: string): string {
  const combined = `${existingSummary} ${newSegment}`.trim()
  const sentences = combined.match(/[^.!?]+[.!?]+/g)
  if (!sentences || sentences.length <= MAX_SUMMARY_SENTENCES_PER_SCENE) return combined
  return sentences.slice(-MAX_SUMMARY_SENTENCES_PER_SCENE).map(s => s.trim()).join(' ')
}

/**
 * Generate (or extend) the campaign log entry for a scene.
 *
 * Prefers the AI's own genuine recap (scene_summary) and named beats
 * (new_timeline_events' titles) — both already produced in the same
 * resolution call, so this costs nothing extra. Falls back to a crude
 * first-few-sentences truncation of scene_text only when those are
 * missing (a repaired/degraded response never includes them) — that
 * truncation used to be the only path, which is why old log entries read
 * as raw prose cut off mid-quote rather than an actual summary.
 *
 * One entry per scene, not per exchange: a scene can resolve several
 * exchanges before the party moves on, and scene_summary only describes
 * the exchange that just resolved — creating a fresh row every time
 * produced a wall of near-duplicate "Scene N" entries, each re-narrating
 * the same ongoing fight/conversation one beat later. An existing entry
 * for this sceneId is extended (summary appended, highlights merged)
 * instead of a new row being created.
 */
async function generateCampaignLog(
  campaignId: string,
  sceneId: string,
  turnNumber: number,
  sceneText: string,
  sceneSummary?: string,
  timelineEvents?: Array<{ title: string; visibility: string }>,
  inGameDate?: string,
  duration?: string | null,
  inGameDayNumber?: number
): Promise<void> {
  const newSegment = sceneSummary?.trim() || fallbackSummaryFromSceneText(sceneText)

  // Publicly-visible timeline events the AI named this scene — real,
  // complete headlines it wrote to mark a notable beat, not sentence
  // fragments matched by a fixed keyword list.
  const newHighlights = (timelineEvents || [])
    .filter(e => e.visibility !== 'GM_ONLY' && e.title?.trim())
    .map(e => e.title.trim())

  const existing = await prisma.campaignLog.findFirst({
    where: { campaignId, sceneId, entryType: 'scene' }
  })

  if (existing) {
    const mergedHighlights = Array.from(new Set([...existing.highlights, ...newHighlights]))
      .slice(0, MAX_HIGHLIGHTS_PER_SCENE)

    await prisma.campaignLog.update({
      where: { id: existing.id },
      data: {
        turnNumber,
        summary: appendSummarySegment(existing.summary, newSegment),
        highlights: mergedHighlights,
        // Refreshed the same way turnNumber already was above — this
        // entry represents the scene's log as of its most recent update,
        // not just its first exchange.
        inGameDate,
        duration,
        inGameDayNumber
      }
    })
    return
  }

  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    select: { sceneNumber: true }
  })

  const title = scene ? `Scene ${scene.sceneNumber}` : `Turn ${turnNumber}`

  await prisma.campaignLog.create({
    data: {
      campaignId,
      sceneId,
      turnNumber,
      title,
      summary: newSegment,
      highlights: newHighlights.slice(0, MAX_HIGHLIGHTS_PER_SCENE),
      entryType: 'scene',
      inGameDate,
      duration,
      inGameDayNumber
    }
  })

  // Only a genuinely new scene entry (not an update extending an ongoing
  // one) advances the count a milestone is measured against - best-effort,
  // never allowed to affect the real log entry just created above.
  const sceneLogCount = await prisma.campaignLog.count({
    where: { campaignId, entryType: 'scene' }
  })
  await checkAndCreateMilestone(campaignId, sceneLogCount, sceneTurn(turnNumber), inGameDayNumber)
}

/**
 * Whether this exchange is a scene's first (no prior resolution text
 * banked yet) — gates map (re)generation to once per scene rather than
 * once per exchange (see the 7.5 map-generation step above). Pure and
 * exported so it's unit-testable without mocking the whole resolution
 * pipeline.
 */
export function isFirstSceneExchange(existingResolutions: unknown[]): boolean {
  return existingResolutions.length === 0
}

/**
 * Last-resort summary when the AI didn't report scene_summary (only
 * happens on a repaired/degraded response) — a real summary beats
 * nothing, but this is a truncation, not a summary, so it's the fallback
 * and never the primary path.
 */
export function fallbackSummaryFromSceneText(sceneText: string): string {
  const sentences = sceneText.match(/[^.!?]+[.!?]+/g) || []
  // Each match keeps its leading whitespace from the source text (the
  // regex only excludes .!?), so join on trimmed fragments rather than
  // raw ones to avoid double spaces between sentences.
  const summary = sentences.slice(0, 3).map(s => s.trim()).join(' ')
  if (summary) return summary
  return truncateWithEllipsis(sceneText, 300)
}

/**
 * Update wiki entries based on scene resolution
 * This syncs NPCs, factions, and other entities mentioned in the AI response
 */
async function updateWikiEntries(
  campaignId: string,
  turnNumber: number,
  aiResponse: AIGMResponse
): Promise<void> {
  // Get existing NPCs and Factions from database. Fog of war: only
  // discovered ones get a wiki entry — the wiki is readable by every
  // campaign member (not just admins), so syncing an undiscovered entity
  // here would leak its existence regardless of what the AI's own prompt
  // filtering already does.
  const [npcs, factions] = await Promise.all([
    prisma.nPC.findMany({ where: { campaignId, isDiscovered: true } }),
    prisma.faction.findMany({
      where: { campaignId, isDiscovered: true },
      include: { territories: { where: { isDiscovered: true } } },
    })
  ])

  // Update or create NPC wiki entries
  for (const npc of npcs) {
    const existing = await prisma.wikiEntry.findFirst({
      where: {
        campaignId,
        entryType: 'NPC',
        name: npc.name
      }
    })

    const npcSummary = buildNpcWikiSummary(npc)

    if (existing) {
      // Refresh the concise current-status summary on every mention, even
      // though the fuller description only regenerates via the tick's
      // significant-change sync (wikiSync.ts) — see #167/#168.
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: {
          summary: npcSummary,
          lastSeenTurn: turnNumber,
          updatedAt: new Date()
        }
      })
    } else {
      // Create new entry
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'NPC',
          name: npc.name,
          summary: npcSummary,
          description: npc.description || `${npc.name} is a character encountered during the adventure.`,
          tags: [],
          aliases: [],
          importance: 'normal',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }

  // Update or create Faction wiki entries
  for (const faction of factions) {
    const existing = await prisma.wikiEntry.findFirst({
      where: {
        campaignId,
        entryType: 'FACTION',
        name: faction.name
      }
    })

    const factionSummary = buildFactionWikiSummary(faction)

    if (existing) {
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: {
          summary: factionSummary,
          lastSeenTurn: turnNumber,
          updatedAt: new Date()
        }
      })
    } else {
      const baseDescription = faction.description || `${faction.name} is a group or organization in the world.`
      const territoryLine = faction.territories.length > 0
        ? `Controls: ${faction.territories.map((t) => t.name).join(', ')}`
        : null
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'FACTION',
          name: faction.name,
          summary: factionSummary,
          description: [baseDescription, territoryLine].filter(Boolean).join('\n\n'),
          tags: [],
          aliases: [],
          importance: 'normal',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }

  // Update clock entries. Fog of war: hidden clocks get no wiki entry — the
  // wiki is readable by every campaign member, and a GM-hidden clock's name/
  // description/exact progress leaking there would defeat isHidden entirely
  // (the wiki route's read-side filter deliberately passes CLOCK entries
  // through, on the assumption this write-side gate exists).
  const clocks = await prisma.clock.findMany({ where: { campaignId, isHidden: false } })
  for (const clock of clocks) {
    const existing = await prisma.wikiEntry.findFirst({
      where: {
        campaignId,
        entryType: 'CLOCK',
        name: clock.name
      }
    })

    const progress = `${clock.currentTicks}/${clock.maxTicks}`
    const clockDesc = `${clock.description}\n\nProgress: ${progress}`
    const clockSummary = buildClockWikiSummary(clock)
    // Categorization: the wiki page groups each tab's list by tags[0].
    // Set on the update path too — not just create — so a clock created
    // before this existed still picks up its category on the very next
    // sync, no backfill script needed.
    const clockTags = clock.category ? [clock.category] : []

    if (existing) {
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: {
          summary: clockSummary,
          description: clockDesc,
          tags: clockTags,
          lastSeenTurn: turnNumber,
          updatedAt: new Date()
        }
      })
    } else {
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'CLOCK',
          name: clock.name,
          summary: clockSummary,
          description: clockDesc,
          tags: clockTags,
          aliases: [],
          importance: 'major',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }

  // Sync Location records to wiki entries
  const locations = await prisma.location.findMany({
    where: { campaignId, isDiscovered: true },
    include: { ownerFaction: true },
  })
  for (const location of locations) {
    const existing = await prisma.wikiEntry.findFirst({
      where: { campaignId, entryType: 'LOCATION', name: location.name }
    })

    const locDesc = [
      location.description,
      location.locationType ? `Type: ${location.locationType}` : null,
      // Fog of war: only name the controlling faction if that faction is
      // itself discovered — territory shouldn't out a hidden faction's
      // existence any more than the AI's own prompt is allowed to.
      location.ownerFaction?.isDiscovered ? `Controlled by: ${location.ownerFaction.name}` : null,
    ].filter(Boolean).join('\n\n') || `${location.name} is a location in the world.`

    // Categorization: set on update too so a location created before this
    // existed still picks up its category tag on the next sync.
    const locationTags = location.locationType ? [location.locationType] : []
    const locationSummary = buildLocationWikiSummary(location)

    if (existing) {
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: { summary: locationSummary, description: locDesc, tags: locationTags, lastSeenTurn: turnNumber, updatedAt: new Date() }
      })
    } else {
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'LOCATION',
          name: location.name,
          summary: locationSummary,
          description: locDesc,
          tags: locationTags,
          aliases: [],
          importance: 'normal',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }

  // Sync Quest records to wiki entries. Quests are inherently
  // player-visible (they were given to the party on-screen), so no
  // discovery gate — description regenerated each sync like clocks.
  const quests = await prisma.quest.findMany({ where: { campaignId } })
  for (const quest of quests) {
    const existing = await prisma.wikiEntry.findFirst({
      where: { campaignId, entryType: 'QUEST', name: quest.name }
    })

    const statusLine = quest.status === 'ACTIVE' ? 'In progress' : quest.status.charAt(0) + quest.status.slice(1).toLowerCase()
    const questDesc = [
      quest.description,
      quest.objective ? `Objective: ${quest.objective}` : null,
      quest.givenBy ? `Given by: ${quest.givenBy}` : null,
      quest.reward ? `Reward: ${quest.reward}` : null,
      `Status: ${statusLine}`,
      quest.progressLog ? `Progress:\n${quest.progressLog}` : null,
    ].filter(Boolean).join('\n\n')
    // Categorization: set on update too — a quest's status is exactly the
    // grouping the Quests page itself already uses, and it changes over
    // the quest's life, so this needs to stay current on every sync, not
    // just at creation.
    const questTags = [quest.status.toLowerCase()]
    const questSummary = buildQuestWikiSummary(quest)

    if (existing) {
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: {
          summary: questSummary,
          description: questDesc,
          tags: questTags,
          isActive: quest.status === 'ACTIVE',
          lastSeenTurn: turnNumber,
          updatedAt: new Date()
        }
      })
    } else {
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'QUEST',
          name: quest.name,
          summary: questSummary,
          description: questDesc,
          tags: questTags,
          aliases: [],
          importance: 'major',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }

  // Sync the party's items to wiki entries — aggregated across every
  // living character's inventory (there is no Item table; see
  // lib/game/itemRegistry.ts). Entries for items the party no longer
  // carries are left in place as a record, like every other entry type.
  const inventoryCharacters = await prisma.character.findMany({
    where: { campaignId, isAlive: true },
    select: { name: true, inventory: true }
  })
  const aggregatedItems = aggregateInventoryItems(inventoryCharacters)
  for (const item of aggregatedItems) {
    const existing = await prisma.wikiEntry.findFirst({
      where: { campaignId, entryType: 'ITEM', name: item.name }
    })
    const itemDesc = describeAggregatedItem(item)
    const itemSummary = buildItemWikiSummary(itemDesc)

    if (existing) {
      await prisma.wikiEntry.update({
        where: { id: existing.id },
        data: { summary: itemSummary, description: itemDesc, tags: item.tags, lastSeenTurn: turnNumber, updatedAt: new Date() }
      })
    } else {
      await prisma.wikiEntry.create({
        data: {
          campaignId,
          entryType: 'ITEM',
          name: item.name,
          summary: itemSummary,
          description: itemDesc,
          tags: item.tags,
          aliases: [],
          importance: 'normal',
          lastSeenTurn: turnNumber,
          createdBy: 'ai'
        }
      })
    }
  }
}

/**
 * Heal living characters as in-game time passes.
 *
 * Scoped to the whole campaign rather than a scene's participants: time
 * passes for everyone, including the character who sat this scene out, and
 * scoping it to participants would mean a wound heals faster the more you
 * play. Partial hours are carried in the harm state so the accrual
 * survives across exchanges — see accrueNaturalRecovery.
 */
export async function applyNaturalRecovery(campaignId: string, hoursElapsed: number, turnNumber: number): Promise<void> {
  const characters = await prisma.character.findMany({
    where: { campaignId, isAlive: true },
    select: { id: true, name: true, harm: true, conditions: true },
  })

  for (const character of characters) {
    const state = parseHarmState(character.conditions)
    // A lasting injury outlives the wound, so it mends at full health too.
    const injuries = mendInjuries(state.conditions, hoursElapsed)
    if (character.harm <= 0 && !state.conditions.some((c) => c.lasting)) continue

    const result = accrueNaturalRecovery({
      harm: character.harm,
      restHours: state.restHours,
      hoursElapsed,
      conditions: state.conditions,
    })

    // Always persist the carried hours, even when nothing healed yet —
    // dropping the remainder is how "a few hours at a time" would add up
    // to never.
    const data: Record<string, unknown> = {
      conditions: {
        ...state,
        conditions: backOnTheirFeet(result.newHarm, injuries.conditions),
        restHours: result.restHours,
        conditionHistory: injuries.mended.reduce((log, c) => appendConditionHistory(log, c, turnNumber), state.conditionHistory),
      },
    }
    if (result.healed > 0) {
      data.harm = result.newHarm
      console.log(`🌙 ${character.name}: ${result.message}`)
    }
    await prisma.character.update({ where: { id: character.id }, data })
  }
}
