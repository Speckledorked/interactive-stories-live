// src/lib/game/tick/ambitionTick.ts
// World Sim Phase 2 — factions autonomously commit to a major ambition
// while pursuing an outward-looking goal (EXPAND, ENRICH, and — Phase 3 —
// DESTABILIZE_RIVAL once relationshipTick.ts gives them a rival to target),
// so events like a region-wide tournament, a war of conquest, or a smear
// campaign can originate from simulation instead of requiring a GM to set
// one up by hand.
//
// Split responsibility, on purpose: this handler deterministically decides
// WHETHER a faction commits to something big this tick (resources high
// enough, goal ambitious enough, not already mid-ambition) and what the
// mechanical shape of it is (how long it takes, how urgently it ticks).
// It does NOT decide the specific flavor (tournament vs. trade fair vs.
// black-market venture) — that's left to the offscreen AI narration path in
// worldTurn.ts, which has the context and creativity to pick something
// that fits the moment and doesn't repeat what's already happened. This
// handler hands off a PendingAmbition with a deterministic fallback name,
// so if the AI call fails or skips it, the ambition still becomes a real
// Clock instead of silently vanishing.
//
// A faction commits to at most one ambition at a time: once it has an
// active (incomplete) spawned clock, this handler leaves it alone until
// that clock resolves.

import type { FactionGoal, FactionArchetype } from '@prisma/client'
import { HIGH_BAND_MIN, MEDIUM_BAND_MIN } from './factionTick'
import { TickContext, TickHandlerResult, WorldChange, PendingAmbition, clamp, findRivalIds, stableHash } from './types'
import { EVENT_CAUSES } from './causes'
import { heard, seemsFailing, seemsSound, whatLeadersBelieve, type Belief } from './hearsay'
import { TIE_INCLUDE, factionTies } from '../tieGraph'
import { BeliefVector } from './beliefTick'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { rosterFactionFilter } from './capOrdering'

// The same HIGH cutoff the rest of the tick uses, referenced rather than
// copied so a rebalance can't drift.
const RESOURCES_HIGH_THRESHOLD = HIGH_BAND_MIN

// Committing to an ambition spends resources rather than only requiring a
// threshold — otherwise an ENRICH faction drifting +4 resources/turn could
// chain straight from one ambition into the next as soon as its cooldown
// clock resolved, for free.
const AMBITION_COMMIT_COST = 20

type AmbitionGoal = 'ENRICH' | 'EXPAND' | 'DESTABILIZE_RIVAL'

// Mechanical shape of an ambition: how long it takes and how it resolves if
// nobody names it. Purely a function of the goal being pursued — a tournament
// and a black-market venture both driven by ENRICH tick at the same pace,
// because pacing is about the goal, not who's chasing it. This mechanical
// `category` is what gets persisted to Clock.category (drives tick speed in
// worldTurn.ts's advanceClocks) and must never be confused with the flavor
// category below, which is narrative only.
// Exported for ambitionResolution.ts's multi-stage continuation (#104),
// which reuses the same mechanical shape for a continuing agenda's clock
// rather than inventing a second pacing table.
export const AMBITION_SHAPES: Partial<Record<FactionGoal, { maxTicks: number; category: string; fallbackConsequence: (factionName: string) => string }>> = {
  ENRICH: {
    maxTicks: 6,
    category: 'social',
    fallbackConsequence: (name) => `${name} comes out ahead, and its coffers and reputation grow.`,
  },
  EXPAND: {
    maxTicks: 8,
    category: 'urgent',
    fallbackConsequence: (name) => `${name} claims new ground, reshaping the region's balance of power.`,
  },
  DESTABILIZE_RIVAL: {
    maxTicks: 5,
    category: 'urgent',
    fallbackConsequence: (name) => `${name} deals a blow to its rival's standing, and returns stronger for the effort.`,
  },
}

// Bounded flavor options the offscreen AI narration path picks from for
// each pending ambition (see worldTurn.ts), keyed by what KIND of
// organization the faction is — a guild and a secret society can both
// pursue ENRICH, but a guild throws a trade fair and a secret society runs
// a black-market venture. Deliberately a fixed list per archetype, not free
// invention, so the AI can't wander off-tone or produce something
// unparseable. Exported so client.ts's prompt builder and worldTurn.ts's
// validation share one source of truth instead of two lists drifting apart.
// The first entry in each list also doubles as the deterministic fallback
// flavor if the AI call fails or skips a faction.
export const AMBITION_CATEGORY_OPTIONS: Record<FactionArchetype, Record<AmbitionGoal, string[]>> = {
  GENERIC: {
    ENRICH: ['tournament', 'trade fair', 'harvest festival', 'trading expedition', 'grand bazaar', 'founding feast'],
    EXPAND: ['military campaign', 'border annexation', 'colonization venture', 'punitive raid', 'siege preparation'],
    DESTABILIZE_RIVAL: ['sabotage campaign', 'smear campaign', 'economic blockade', 'spy infiltration', 'bribery scheme'],
  },
  SECRET_SOCIETY: {
    ENRICH: ['black-market venture', 'blackmail operation', 'smuggling run', 'ritual convocation', 'wealthy patron courting'],
    EXPAND: ['infiltration operation', 'recruitment drive', 'rival cell takeover', 'covert coup', 'network expansion'],
    DESTABILIZE_RIVAL: ['shadow war', 'double agent placement', 'ritual curse', 'discrediting operation', 'rival unmasking'],
  },
  CRIMINAL: {
    ENRICH: ['heist', 'smuggling run', 'extortion racket', 'black-market auction', 'protection racket expansion'],
    EXPAND: ['turf war', 'rival takeover', 'territory grab', 'safehouse network expansion', 'bribery campaign'],
    DESTABILIZE_RIVAL: ['rival gang war', 'hit job', 'territory sabotage', 'informant planting', 'supply line disruption'],
  },
  RELIGIOUS: {
    ENRICH: ['pilgrimage', 'grand festival', 'relic unveiling', 'tithe drive', 'temple consecration'],
    EXPAND: ['missionary campaign', 'conversion crusade', 'new temple founding', 'holy war', 'schism suppression'],
    DESTABILIZE_RIVAL: ['heresy accusation', 'holy inquisition', 'schism incitement', 'excommunication campaign', 'relic theft'],
  },
  MILITARY: {
    ENRICH: ['mercenary contract', 'war games tournament', 'weapons fair', 'veteran recruitment gala'],
    EXPAND: ['military campaign', 'siege preparation', 'border annexation', 'garrison expansion', 'punitive raid'],
    DESTABILIZE_RIVAL: ['covert strike', 'proxy war', 'supply line raid', 'defector recruitment', 'intelligence operation'],
  },
  CORPORATION: {
    ENRICH: ['product launch', 'trade expo', 'shareholder gala', 'merger negotiation', 'ipo campaign'],
    EXPAND: ['hostile takeover', 'market expansion', 'new facility opening', 'competitor buyout', 'lobbying campaign'],
    DESTABILIZE_RIVAL: ['hostile PR campaign', 'patent sabotage', 'talent poaching raid', 'regulatory complaint', 'supply chain disruption'],
  },
  POLITICAL: {
    ENRICH: ['fundraising gala', 'campaign rally', 'endorsement drive', 'coalition summit'],
    EXPAND: ['election campaign', 'coup attempt', 'redistricting push', 'party expansion', 'no-confidence campaign'],
    DESTABILIZE_RIVAL: ['smear campaign', 'scandal exposure', 'voter suppression scheme', 'defection courting', 'no-confidence maneuvering'],
  },
}

// Exported for ambitionResolution.ts's multi-stage continuation naming
// (#104), which reuses the exact same title-casing convention rather than
// reimplementing it.
export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase())
}

export interface AmbitionDecision {
  shouldSpawn: boolean
  maxTicks: number
  category: string
  fallbackFlavor: string
  fallbackName: string
  fallbackConsequence: string
  resourceCost: number
}

/** Pure decision function — no DB access, safe to unit test directly. */
export function decideAmbitionTick(faction: {
  name: string
  goal: FactionGoal
  archetype: FactionArchetype
  resources: number
  hasActiveSpawnedClock: boolean
  /**
   * The NPC leader's ambition disposition (0-100). Optional: undefined
   * means no NPC leader (PC-led or leaderless) and behaves exactly as
   * before. A LOW-ambition leader (< MEDIUM_BAND_MIN) never gambles the
   * treasury on a grand scheme — ambitions are the leader's appetite made
   * mechanical, not just the faction's balance sheet.
   */
  leaderAmbition?: number
  /**
   * Total OUTSTANDING faction-debt this faction owes. Optional: absent
   * means pre-debt behavior exactly. A faction already in hock doesn't
   * get to pretend the treasury is full — the debt nets against
   * resources for the HIGH threshold, so a heavily indebted faction
   * sits ambitions out until it pays down.
   */
  outstandingDebt?: number
}): AmbitionDecision {
  const shape = AMBITION_SHAPES[faction.goal]
  const flavorOptions = shape ? AMBITION_CATEGORY_OPTIONS[faction.archetype]?.[faction.goal as AmbitionGoal] : undefined
  const leaderWontGamble =
    faction.leaderAmbition !== undefined && faction.leaderAmbition < MEDIUM_BAND_MIN
  // Debt nets against the treasury for the commitment bar — owing money
  // is the opposite of being rich enough to gamble.
  const effectiveResources = faction.resources - (faction.outstandingDebt ?? 0)
  const shouldSpawn =
    !!shape &&
    !!flavorOptions &&
    effectiveResources >= RESOURCES_HIGH_THRESHOLD &&
    !faction.hasActiveSpawnedClock &&
    !leaderWontGamble

  if (!shouldSpawn || !shape || !flavorOptions) {
    return { shouldSpawn: false, maxTicks: 0, category: '', fallbackFlavor: '', fallbackName: '', fallbackConsequence: '', resourceCost: 0 }
  }

  const fallbackFlavor = flavorOptions[0]

  return {
    shouldSpawn: true,
    maxTicks: shape.maxTicks,
    category: shape.category,
    fallbackFlavor,
    fallbackName: `${faction.name} ${titleCase(fallbackFlavor)}`,
    fallbackConsequence: shape.fallbackConsequence(faction.name),
    resourceCost: AMBITION_COMMIT_COST,
  }
}

export async function tickFactionAmbitions(ctx: TickContext): Promise<TickHandlerResult> {
  const factions = await ctx.db.faction.findMany({
    where: {
      campaignId: ctx.campaignId,
      isActive: true,
      // #375: narrows this tick's roster further (only three goals are
      // eligible for an ambition) — narrowing is fine, widening is not.
      ...rosterFactionFilter(ctx),
      goal: { in: ['ENRICH', 'EXPAND', 'DESTABILIZE_RIVAL'] },
    },
    include: {
      spawnedClocks: {
        select: { currentTicks: true, maxTicks: true },
      },
      // #373: DESTABILIZE_RIVAL aims at whichever faction is on record as
      // a rival — an edge now, not a key in a JSON column.
      ...TIE_INCLUDE,
    },
  })

  // A faction currently fighting a war sits ambitions out entirely — it's
  // already paying attrition every turn, and it shouldn't be throwing a
  // tournament while its army bleeds. Because tickWars runs earlier in the
  // handler order (see worldTick.ts), this also covers wars declared or
  // joined THIS tick, not just pre-existing ones.
  const warParticipants = await ctx.db.warParticipant.findMany({
    where: { war: { campaignId: ctx.campaignId, status: 'ESCALATING' } },
    select: { factionId: true },
  })
  const factionIdsAtWar = new Set(warParticipants.map((p) => p.factionId))

  // The leader's ambition gates the commitment — read once for the whole
  // roster. An NPC leader is the row with factionRole 'LEADER' (see
  // leadershipTick.ts); a PC-led or leaderless faction has no NPC
  // disposition to read and keeps the pre-gate behavior (neutral).
  const leaderRows = await ctx.db.nPC.findMany({
    where: {
      campaignId: ctx.campaignId,
      isAlive: true,
      factionId: { in: factions.map((f) => f.id) },
      factionRole: 'LEADER',
    },
    select: { id: true, factionId: true, disposition: true },
  })
  const believes = await whatLeadersBelieve(ctx, leaderRows)
  const leaderAmbitionByFaction = new Map<string, number>()
  for (const row of leaderRows) {
    if (!row.factionId) continue
    const ambition = parseDisposition(row.disposition)?.ambition ?? NEUTRAL_DISPOSITION.ambition
    if (!leaderAmbitionByFaction.has(row.factionId)) {
      leaderAmbitionByFaction.set(row.factionId, ambition)
    }
  }

  // Outstanding debt nets against the ambition resource bar — one batched
  // read for the whole roster, summed per debtor faction.
  const outstandingDebts = await ctx.db.factionDebt.findMany({
    where: {
      campaignId: ctx.campaignId,
      status: 'OUTSTANDING',
      debtorFactionId: { in: factions.map((f) => f.id) },
    },
    select: { debtorFactionId: true, amount: true },
  })
  const outstandingDebtByFaction = new Map<string, number>()
  for (const debt of outstandingDebts) {
    outstandingDebtByFaction.set(
      debt.debtorFactionId,
      (outstandingDebtByFaction.get(debt.debtorFactionId) ?? 0) + debt.amount
    )
  }

  const changes: WorldChange[] = []
  const pendingAmbitions: PendingAmbition[] = []

  for (const faction of factions) {
    if (factionIdsAtWar.has(faction.id)) continue

    const hasActiveSpawnedClock = faction.spawnedClocks.some((c) => c.currentTicks < c.maxTicks)
    const decision = decideAmbitionTick({
      name: faction.name,
      goal: faction.goal,
      archetype: faction.archetype,
      resources: faction.resources,
      hasActiveSpawnedClock,
      leaderAmbition: leaderAmbitionByFaction.get(faction.id),
      outstandingDebt: outstandingDebtByFaction.get(faction.id) ?? 0,
    })

    if (!decision.shouldSpawn) continue

    // DESTABILIZE_RIVAL ambitions get aimed at whichever faction is on
    // record as a rival, so resolution can apply real damage to a specific
    // named faction instead of only affecting the one that committed to it.
    let targetFactionId: string | undefined
    let targetFactionName: string | undefined
    let thought: Belief | undefined
    if (faction.goal === 'DESTABILIZE_RIVAL') {
      const rivalIds = findRivalIds(factionTies(faction))
      const living = rivalIds.length > 0 ? await ctx.db.faction.findMany({ where: { id: { in: rivalIds }, isActive: true }, select: { id: true, name: true } }) : []
      const rivals = rivalIds.flatMap((id) => living.find((r) => r.id === id) ?? [])
      const seen = (r: { id: string }) => believes(faction.id, r.id)
      // The one it has heard is weakest, then the oldest grudge, and last one
      // said to be in the best of health.
      const rival = rivals.find((r) => seemsFailing(seen(r))) ?? rivals.find((r) => !seemsSound(seen(r))) ?? rivals[0]
      if (rival) {
        targetFactionId = rival.id
        targetFactionName = rival.name
        thought = seemsFailing(seen(rival)) ? seen(rival) : undefined
      }
    }

    const resourcesAfterCost = clamp(faction.resources - decision.resourceCost, 0, 100)
    if (!ctx.dryRun) {
      await ctx.db.faction.update({
        where: { id: faction.id },
        data: { resources: resourcesAfterCost },
      })
    }

    pendingAmbitions.push({
      factionId: faction.id,
      factionName: faction.name,
      goal: faction.goal,
      archetype: faction.archetype,
      maxTicks: decision.maxTicks,
      category: decision.category,
      fallbackFlavor: decision.fallbackFlavor,
      fallbackName: decision.fallbackName,
      fallbackConsequence: decision.fallbackConsequence,
      targetFactionId,
      targetFactionName,
    })

    const committed: WorldChange = {
      entityType: 'FACTION',
      entityId: faction.id,
      entityName: faction.name,
      campaignId: ctx.campaignId,
      field: 'ambitionCommitted',
      previousValue: '(none)',
      newValue: '(taking shape)',
      reason: `${faction.name} committed its resources to a major undertaking while pursuing ${faction.goal}${thought ? `, against ${targetFactionName}, which it has heard is falling apart` : ''}`,
      significant: true,
      importance: 'MAJOR',
    }
    if (thought) committed.causes = [...EVENT_CAUSES['faction.ambitionCommitted'](committed, []), ...heard(thought)]
    changes.push(committed)

    changes.push({
      entityType: 'FACTION',
      entityId: faction.id,
      entityName: faction.name,
      campaignId: ctx.campaignId,
      field: 'resources',
      previousValue: faction.resources,
      newValue: resourcesAfterCost,
      reason: `${faction.name} spent ${decision.resourceCost} resources committing to this ambition`,
      significant: false,
      importance: 'NORMAL',
      causes: [{ type: 'faction.ambitionCommitted', target: [faction.id], within: 0 }],
    })
  }

  return { changes, pendingAmbitions }
}

export interface AmbitionOutcome {
  success: boolean
  resourceDelta: number
  stabilityDelta: number
  militaryDelta: number
  threatLevelDelta: number
  consequenceText: string
  /** Only ever non-zero for a successful DESTABILIZE_RIVAL outcome with a named target — see resolveCompletedAmbitions in worldTurn.ts, which applies these to the target faction, not the acting one. A failed scheme never reaches the target at all. */
  targetStabilityDelta: number
  targetResourceDelta: number
}

// Success chance scales with whichever stat the goal actually leans on —
// military for a campaign of conquest, resources for a tournament/trade
// venture — so a faction that's already strong where it counts is more
// likely to pull it off, but never guaranteed (40-90% band) and never
// hopeless even when weak. Deterministic via stableHash seeded by the
// faction+clock pair, so the same ambition always resolves the same way;
// no Math.random(), consistent with the rest of the tick.
const SUCCESS_FLOOR = 40
const SUCCESS_CEILING = 90
const SUCCESS_STAT_WEIGHT = 0.5
// When the ambition's goal has drifted off the faction's LIVE goal by
// resolution time (see ambitionResolution.ts) the faction's heart isn't
// fully in it — the project resolves with a harder path to success, this
// many points off the chance before the success band clamps it. The
// floor/ceiling are unchanged: drift widens the failure band inside them,
// it doesn't move them.
const GOAL_DRIFT_SUCCESS_PENALTY = 15

/** Pure decision function — no DB access, safe to unit test directly. */
export function decideAmbitionOutcome(input: {
  factionId: string
  clockId: string
  factionName: string
  goal: FactionGoal
  resources: number
  military: number
  /** Only meaningful for DESTABILIZE_RIVAL — the rival this ambition is aimed at, if one was on record when it was committed to. */
  targetFactionName?: string
  /**
   * Whether the ambition's goal drifted off the faction's LIVE goal by
   * resolution time — when true, successChance drops by
   * GOAL_DRIFT_SUCCESS_PENALTY before clamping. Defaults false (absent
   * flag = no drift), keeping every existing caller untouched.
   */
  goalDriftedMidClock?: boolean
}): AmbitionOutcome {
  const relevantStat = input.goal === 'EXPAND' || input.goal === 'DESTABILIZE_RIVAL' ? input.military : input.resources
  const baseChance = clamp(SUCCESS_FLOOR + relevantStat * SUCCESS_STAT_WEIGHT, SUCCESS_FLOOR, SUCCESS_CEILING)
  const successChance = clamp(
    input.goalDriftedMidClock ? baseChance - GOAL_DRIFT_SUCCESS_PENALTY : baseChance,
    SUCCESS_FLOOR,
    SUCCESS_CEILING
  )
  const roll = stableHash(`${input.factionId}:${input.clockId}`) % 100
  const success = roll < successChance

  if (input.goal === 'EXPAND') {
    return success
      ? { success: true, resourceDelta: 0, stabilityDelta: -2, militaryDelta: 6, threatLevelDelta: 1, targetStabilityDelta: 0, targetResourceDelta: 0, consequenceText: `${input.factionName} claims new ground, reshaping the region's balance of power.` }
      : { success: false, resourceDelta: -8, stabilityDelta: -4, militaryDelta: -3, threatLevelDelta: 0, targetStabilityDelta: 0, targetResourceDelta: 0, consequenceText: `${input.factionName} overextends and is thrown back, its ambitions costing more than they gained.` }
  }

  if (input.goal === 'DESTABILIZE_RIVAL') {
    const rival = input.targetFactionName || 'its rival'
    // A failed scheme never reaches the target at all — it unravels before
    // doing any real damage, hence targetDeltas of 0 on the failure branch.
    return success
      ? { success: true, resourceDelta: -3, stabilityDelta: 1, militaryDelta: 2, threatLevelDelta: 1, targetStabilityDelta: -4, targetResourceDelta: -3, consequenceText: `${input.factionName} deals a blow to ${rival}'s standing, and returns stronger for the effort.` }
      : { success: false, resourceDelta: -5, stabilityDelta: -3, militaryDelta: -4, threatLevelDelta: 0, targetStabilityDelta: 0, targetResourceDelta: 0, consequenceText: `${input.factionName}'s scheme against ${rival} unravels, costing it dearly.` }
  }

  return success
    ? { success: true, resourceDelta: 10, stabilityDelta: 2, militaryDelta: 0, threatLevelDelta: 1, targetStabilityDelta: 0, targetResourceDelta: 0, consequenceText: `${input.factionName} comes out ahead, and its coffers and reputation grow.` }
    : { success: false, resourceDelta: -6, stabilityDelta: -3, militaryDelta: 0, threatLevelDelta: 0, targetStabilityDelta: 0, targetResourceDelta: 0, consequenceText: `${input.factionName}'s effort falls flat, and the setback dents its standing.` }
}

// #104: multi-stage ambitions. A successful ambition can spawn a new clock
// continuing the same agenda instead of resolving cleanly — see
// Clock.agendaId's schema comment for the chain-of-custody id scheme.
// Capped at MAX_AGENDA_STAGES so an agenda can't chain forever, and gated
// on the faction's own belief still supporting more of the same, tying
// this directly to beliefTick.ts rather than continuing unconditionally
// every time.
export const MAX_AGENDA_STAGES = 3
const AGENDA_CONTINUATION_BELIEF_THRESHOLD = 60

export interface AgendaContinuationInput {
  outcomeSuccess: boolean
  goal: AmbitionGoal
  /** Parsed Faction.beliefVector, or null if the faction has never drifted. */
  belief: BeliefVector | null
  /** How many clocks already exist in this agenda's chain, including the
   * one that just completed (1 for a first-ever ambition, 2+ once a prior
   * continuation already happened). */
  priorStageCount: number
}

/**
 * Pure — whether a just-completed ambition spawns a new clock continuing
 * the same agenda instead of resolving cleanly. A failure ends the arc, it
 * never escalates it. No belief on record (never drifted) means no
 * continuation — this mechanic is additive on top of existing behavior,
 * not a new default for every faction.
 */
export function decideAgendaContinuation(input: AgendaContinuationInput): boolean {
  if (!input.outcomeSuccess) return false
  if (input.priorStageCount >= MAX_AGENDA_STAGES) return false
  if (!input.belief) return false
  const relevantAxis = input.goal === 'ENRICH' ? input.belief.mercantilism : input.belief.aggression
  return relevantAxis >= AGENDA_CONTINUATION_BELIEF_THRESHOLD
}

/**
 * Pure — deterministic name/flavor for a continuation clock, same
 * archetype-keyed bounded-list convention as decideAmbitionTick's
 * fallbackName (stableHash-selected, not AI-picked — a continuation is a
 * mechanical extension of an already-committed agenda, not a fresh
 * creative event that needs the AI narration pass).
 */
export function buildAgendaContinuationName(
  factionName: string,
  archetype: FactionArchetype,
  goal: AmbitionGoal,
  stageNumber: number
): { name: string; flavor: string } {
  const options = AMBITION_CATEGORY_OPTIONS[archetype]?.[goal] ?? ['undertaking']
  const flavor = options[stableHash(`${factionName}:${goal}:${stageNumber}`) % options.length]
  const stageLabel = stageNumber === 2 ? 'II' : stageNumber === 3 ? 'III' : `Stage ${stageNumber}`
  return { name: `${factionName} ${titleCase(flavor)} ${stageLabel}`, flavor }
}
