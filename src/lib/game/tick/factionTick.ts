// src/lib/game/tick/factionTick.ts
// World Sim Phase 1 — Faction state, driven by `goal`, not randomly.
// World Sim Phase 3 — `goal` itself is reassessed automatically every tick
// from the faction's resulting stats (see decideFactionGoalReassessment
// below), not just set once by a GM and left alone. The admin panel's goal
// picker still exists as a seed/override, but expect the simulation to
// steer it back toward whatever its circumstances justify. This file also
// owns the two lifecycle events that can end or begin a faction's
// independent existence: collapse (absorbed by a rival, or succeeded by a
// smaller remnant) and the founding that comes out of it.
// World Sim Phase 6 — the one exception to automatic goal reassessment: a
// faction with a player character as its leader (Faction.leaderCharacterId)
// keeps whatever goal the player set, since strategic direction is their
// call, not the tick's. Everything else about it still ticks normally.
//
// Each goal applies a small fixed delta to the 4 tracked fields (resources,
// stability, military). Capped at 10 factions per campaign, consistent with
// existing campaign scale elsewhere in the codebase.

import type { Faction, FactionGoal } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange, clamp, findRivalId, findRivalIds, hasActiveRival } from './types'
import { heard, seemsFailing, seemsSound, whatLeadersBelieve } from './hearsay'
import { fell, warOver, type CauseRef } from './causes'
import { TIE_INCLUDE, factionTies } from '../tieGraph'
import { BeliefVector, parseBeliefVector } from './beliefTick'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { rosterFactionFilter } from './capOrdering'
import { isUniqueConstraintViolation } from '../worldUpdaters/uniqueConstraintGuard'

interface FactionDelta {
  resources: number
  stability: number
  military: number
}

// Deterministic — same goal always produces the same delta. This is the
// entire "based on their goal, not randomly" requirement.
const GOAL_DELTAS: Record<FactionGoal, FactionDelta> = {
  EXPAND: { resources: -3, stability: -1, military: 2 },
  DEFEND: { resources: -1, stability: 2, military: 1 },
  ENRICH: { resources: 4, stability: 1, military: -1 },
  DESTABILIZE_RIVAL: { resources: -2, stability: -1, military: 1 },
  CONSOLIDATE: { resources: 1, stability: 2, military: 0 },
}

import { band } from './types'

// The band cutoffs live in ./types.ts (imported from there) so modules
// factionTick itself imports can share the banding without an import
// cycle — re-exported here so every existing `from './factionTick'`
// importer keeps working unchanged.
export { MEDIUM_BAND_MIN, HIGH_BAND_MIN, band } from './types'
export type { Band } from './types'

export interface FactionTickDecision {
  resources: number
  stability: number
  military: number
}

// Population becomes load-bearing here: a faction whose owned locations
// hold a real populace recruits from it. Opt-in — undefined means the
// campaign doesn't track population and behavior is unchanged. Zero or
// below-threshold means no bonus, never a penalty.
const MANPOWER_POPULATION_THRESHOLD = 100
const MANPOWER_MILITARY_BONUS = 1
// Residents fleeing a faction's territory rattle it — one stability per
// emptied location last turn, capped so a single bad town can't zero a
// faction in one turn.
const FLIGHT_STABILITY_HIT_PER_LOCATION = 1
const MAX_FLIGHT_STABILITY_HIT = 3

/** Pure decision function — no DB access, safe to unit test directly. */
export function decideFactionTick(faction: {
  resources: number
  stability: number
  military: number
  goal: FactionGoal
  /** Total population across the faction's owned locations. Undefined = untracked (legacy behavior). */
  totalPopulation?: number
}): FactionTickDecision {
  const delta = GOAL_DELTAS[faction.goal]
  const manpowerBonus =
    faction.totalPopulation !== undefined && faction.totalPopulation >= MANPOWER_POPULATION_THRESHOLD
      ? MANPOWER_MILITARY_BONUS
      : 0
  return {
    resources: clamp(faction.resources + delta.resources, 0, 100),
    stability: clamp(faction.stability + delta.stability, 0, 100),
    military: clamp(faction.military + delta.military + manpowerBonus, 0, 100),
  }
}

// Priority order matters: a faction in crisis fixes that before anything
// else, regardless of how rich or armed it is. DESTABILIZE_RIVAL only
// becomes reachable once the faction actually has a rival on record (see
// relationshipTick.ts) — otherwise there's nothing for it to mean.
/** Pure decision function — no DB access, safe to unit test directly. */
/**
 * How long a faction sticks with a goal before circumstances are allowed to
 * talk it out of one (#79).
 *
 * Without this the tick had no memory of what a faction was *just doing*,
 * and the arithmetic produced a permanent oscillation. A faction with a
 * rival and a strong army sitting near the LOW/MEDIUM resource cutoff runs:
 * DESTABILIZE_RIVAL drains 2 resources a turn until it dips under 34,
 * ENRICH earns 4 and lifts it back over, which immediately re-qualifies
 * DESTABILIZE_RIVAL — a three-turn cycle that repeats forever. The faction
 * abandons its scheme every third turn to go make money, resumes it, and
 * never accumulates enough to actually do anything.
 *
 * Three turns is deliberately short. This is meant to stop a faction
 * flip-flopping across a band boundary, not to make it stubborn — a real
 * shift in circumstances should still redirect it, just not a one-point
 * drift back and forth over the same line.
 */
export const GOAL_COMMITMENT_TURNS = 3

// #202: the goal-history lookback below only ever needs to know whether a
// faction's most recent goal change happened within the GOAL_COMMITMENT_TURNS
// window — anything older already means "free to reconsider" whether or not
// it's visible. This is a generous multiple of that window (not a tight
// fit), so normal play never loses real commitment behavior; it exists to
// keep the query bounded regardless of campaign age, not to trim it close.
export const GOAL_HISTORY_LOOKBACK_TURNS = GOAL_COMMITMENT_TURNS * 10
// Backstop against a pathological single-window burst (e.g. a campaign
// with an unusually high admin-configured factionCap) — see #221's debt
// query for the same "generous backstop, not a precision cap" convention.
const GOAL_HISTORY_ROW_BACKSTOP = 500

// #104: how strongly a belief axis has to have drifted from NEUTRAL_BELIEF
// (50) before it's allowed to redirect goal choice on its own. Deliberately
// high — a faction has to have drifted substantially (many repeated events;
// see beliefTick.ts's DRIFT_AMOUNT=4 per event) for disposition to override
// what the stat bands alone would pick, matching "a small delta... as an
// additional weighted input" rather than a dominant override at neutral.
const BELIEF_OVERRIDE_THRESHOLD = 80

// #207: how many concurrently-unresolved ActiveWake rows it takes before a
// faction is treated as still reeling, not just having recently lost one
// member — a single ordinary-member wake is already a normal cost of doing
// business (see wakeTick.ts's own goal-progress penalty), so the bar is
// "more than one," not "any."
const WAKE_CRISIS_THRESHOLD = 2

/** What tipped the decision, for tracing it back to an event. */
export type GoalDriver = 'stability' | 'losses' | 'war' | 'poverty' | 'belief' | 'rival' | 'news' | 'strength' | 'quiet'

export interface FactionGoalExplanation {
  goal: FactionGoal
  driver: GoalDriver
  /** Human-readable trace of which check fired, in evaluation order — the
   * same branches decideFactionGoalReassessment picks from, just narrated
   * instead of discarded. #94: admin tooling reads this to show a host
   * WHY a faction is about to reassess (or hold) its goal, not just that
   * it did. */
  reasoning: string[]
}

/**
 * Pure — the full goal-reassessment decision, WITH the reasoning trace.
 * decideFactionGoalReassessment below is a thin wrapper over this; the two
 * can never drift apart because there's only one implementation.
 */
export function explainFactionGoalReassessment(faction: {
  resources: number
  stability: number
  military: number
  goal: FactionGoal
  hasRival: boolean
  /**
   * Turns the faction has already held its current goal, read back from the
   * `faction.goal` world events the tick has always written (see
   * worldEventLog.ts). History as a decision input, with no new column:
   * the record of what it decided last time is what stops it thrashing.
   */
  turnsOnCurrentGoal?: number
  /** #104: parsed Faction.beliefVector, or undefined/null when unset — a
   * faction with no drift history yet is untouched by any of the override
   * branches below, identical to pre-#104 behavior. */
  beliefVector?: BeliefVector | null
  /** #207: how many of this faction's ActiveWake rows are still unresolved
   * (recent leader deaths, absorbed collapses it's still reeling from) —
   * see tick/wakeTick.ts. Undefined/0 is untouched by the check below,
   * identical to pre-#207 behavior. */
  activeWakeCount?: number
  /**
   * Whether this faction is currently a participant in an ESCALATING war.
   * A faction with armies in the field holds the line rather than
   * starting grand projects — checked before the goal-commitment lock,
   * same tier as the wake-crisis branch: being at war is a real, ongoing
   * crisis that should always be able to redirect a faction immediately.
   * Undefined/false keeps the pre-war behavior exactly.
   */
  atWar?: boolean
  /** What its leader has heard of the rival in question, when that says
   *  anything: falling apart, or in the best of health. */
  rivalSeems?: 'FAILING' | 'SOUND'
}): FactionGoalExplanation {
  const stabilityBand = band(faction.stability)
  const resourcesBand = band(faction.resources)
  const militaryBand = band(faction.military)
  const reasoning: string[] = [
    `Stability is ${stabilityBand} (${faction.stability}), resources ${resourcesBand} (${faction.resources}), military ${militaryBand} (${faction.military}).`,
  ]

  // Internal cohesion is failing — shore it up before anything ambitious.
  // Checked BEFORE commitment on purpose: a faction coming apart does not
  // stay the course out of consistency, and a crisis is exactly the kind
  // of real change that should always be able to redirect it.
  if (stabilityBand === 'LOW') {
    reasoning.push('Stability has cratered — internal cohesion takes priority over any ambition.')
    return { goal: 'DEFEND', driver: 'stability', reasoning }
  }

  // #207: carrying multiple unresolved wakes is a real, ongoing crisis
  // signal — same tier and same reasoning as the stability-LOW check above
  // (checked before the goal-commitment lock, so a faction genuinely
  // reeling from recent losses can redirect immediately rather than
  // waiting out an old commitment).
  if (Number(faction.activeWakeCount) >= WAKE_CRISIS_THRESHOLD) {
    reasoning.push(`Carrying ${faction.activeWakeCount} unresolved wake(s) (${WAKE_CRISIS_THRESHOLD}+ — still reeling from recent losses) — internal recovery takes priority over any ambition.`)
    return { goal: 'DEFEND', driver: 'losses', reasoning }
  }

  // A faction with armies in the field doesn't launch grand projects — it
  // holds the line. Same tier as the wake-crisis branch above: checked
  // before the commitment lock, so a faction that went to war can pivot
  // immediately instead of waiting out an old EXPAND commitment while its
  // territory burns.
  if (faction.atWar) {
    reasoning.push('At war — holding the line takes priority over any ambition.')
    return { goal: 'DEFEND', driver: 'war', reasoning }
  }

  // Otherwise, hold the current course until it has been given a fair run.
  const held = Number(faction.turnsOnCurrentGoal)
  if (Number.isFinite(held) && held >= 0 && held < GOAL_COMMITMENT_TURNS) {
    reasoning.push(`Has held its current goal (${faction.goal}) for only ${held} turn(s), short of the ${GOAL_COMMITMENT_TURNS}-turn commitment — staying the course rather than reassessing.`)
    return { goal: faction.goal, driver: 'quiet', reasoning }
  }
  // Too poor to attempt anything ambitious — rebuild the treasury first.
  if (resourcesBand === 'LOW') {
    reasoning.push('Resources are too low to attempt anything ambitious — rebuilding the treasury first.')
    return { goal: 'ENRICH', driver: 'poverty', reasoning }
  }

  // #104: a strongly-held disposition can redirect a faction toward a goal
  // the raw stat bands alone wouldn't have picked — same shape as hasRival
  // overriding pure stat-band logic below, just belief-driven instead.
  // Isolationism is checked first: a faction that has drifted toward
  // withdrawal turtles even if it's otherwise strong enough to push
  // outward, and "withdraw" and "push outward" can't both win.
  const belief = faction.beliefVector
  if (belief) {
    reasoning.push(`Belief vector: aggression ${belief.aggression}, isolationism ${belief.isolationism}, mercantilism ${belief.mercantilism}, zealotry ${belief.zealotry} (override threshold ${BELIEF_OVERRIDE_THRESHOLD}).`)
    if (belief.isolationism >= BELIEF_OVERRIDE_THRESHOLD) {
      reasoning.push(`Isolationism has drifted past the override threshold — the faction turtles inward regardless of its stat bands.`)
      return { goal: 'CONSOLIDATE', driver: 'belief', reasoning }
    }
    if (belief.zealotry >= BELIEF_OVERRIDE_THRESHOLD && militaryBand !== 'LOW') {
      const goal = faction.hasRival ? 'DESTABILIZE_RIVAL' : 'EXPAND'
      reasoning.push(`Zealotry has drifted past the override threshold and military isn't LOW — fervor pushes it to ${faction.hasRival ? 'undermine its rival' : 'expand'}.`)
      return { goal, driver: 'belief', reasoning }
    }
    if (belief.mercantilism >= BELIEF_OVERRIDE_THRESHOLD && resourcesBand !== 'HIGH') {
      reasoning.push(`Mercantilism has drifted past the override threshold and resources aren't already HIGH — profit-seeking wins out.`)
      return { goal: 'ENRICH', driver: 'belief', reasoning }
    }
    if (belief.aggression >= BELIEF_OVERRIDE_THRESHOLD && militaryBand !== 'LOW') {
      const goal = faction.hasRival ? 'DESTABILIZE_RIVAL' : 'EXPAND'
      reasoning.push(`Aggression has drifted past the override threshold and military isn't LOW — hostility pushes it to ${faction.hasRival ? 'undermine its rival' : 'expand'}.`)
      return { goal, driver: 'belief', reasoning }
    }
  }

  // Strong enough to act, and there's a known rival to act against —
  // prioritized over blind expansion, since undermining a specific
  // competitor is more strategically pointed than generic growth.
  // What it has heard of that rival decides how strong is strong enough.
  if (faction.hasRival && faction.rivalSeems === 'FAILING' && militaryBand === 'MEDIUM') {
    reasoning.push('Its leader has heard that a rival is falling apart, so a middling military is enough to move against it.')
    return { goal: 'DESTABILIZE_RIVAL', driver: 'news', reasoning }
  }
  if (faction.hasRival && faction.rivalSeems === 'SOUND' && militaryBand === 'HIGH') {
    reasoning.push('Military is HIGH, but its leader has heard that its rival is in the best of health, so it leaves that rival be.')
    const goal = resourcesBand === 'HIGH' ? 'EXPAND' : 'CONSOLIDATE'
    return { goal, driver: 'news', reasoning }
  }
  if (faction.hasRival && militaryBand === 'HIGH') {
    reasoning.push('Military is HIGH and a known rival exists — undermining a specific competitor beats blind expansion.')
    return { goal: 'DESTABILIZE_RIVAL', driver: 'rival', reasoning }
  }
  // Strong on every front that matters for pushing outward — safe to expand.
  if (militaryBand === 'HIGH' && resourcesBand === 'HIGH') {
    reasoning.push('Military and resources are both HIGH — strong enough on every front to push outward.')
    return { goal: 'EXPAND', driver: 'strength', reasoning }
  }
  // Otherwise, hold what it has.
  reasoning.push('No threshold or override fired strongly enough to redirect it — holding what it has.')
  return { goal: 'CONSOLIDATE', driver: 'quiet', reasoning }
}

/** The event behind each driver, for the faction it moved. */
const GOAL_CAUSES: Record<GoalDriver, (id: string) => CauseRef[]> = {
  stability: (id) => [fell('faction.stability', [id])],
  losses: (id) => [fell('faction.stability', [id])],
  war: (id) => [warOver(id)],
  poverty: (id) => [fell('faction.resources', [id])],
  belief: (id) => [{ type: 'faction.beliefVector', target: [id] }],
  rival: (id) => [
    { type: 'faction.relationship', involves: [id], newValue: ['RIVAL'] },
    { type: 'faction.military', target: [id], direction: 'up' },
  ],
  // The news itself is added where the goal changes.
  news: (id) => [{ type: 'faction.relationship', involves: [id], newValue: ['RIVAL'] }],
  strength: (id) => [
    { type: 'faction.military', target: [id], direction: 'up' },
    { type: 'faction.resources', target: [id], direction: 'up' },
  ],
  // Nothing pushed it. If a war just let go of it, that is why it can rest.
  quiet: (id) => [{ type: ['faction.warResolved', 'faction.warEnded', 'faction.peaceMade', 'faction.warLeft'], involves: [id], within: 2 }],
}

export function decideFactionGoalReassessment(faction: Parameters<typeof explainFactionGoalReassessment>[0]): FactionGoal {
  return explainFactionGoalReassessment(faction).goal
}

// The BASE stability level at which a faction collapses — the threshold
// for a faction at peace. Losing pressure in the field moves the
// effective threshold UPWARD (see decideFactionCollapse): a faction
// being routed collapses at a higher stability than one holding its own,
// because the route is already the collapse.
const COLLAPSE_STABILITY_THRESHOLD = 10
// How far the collapse threshold moves with war losing pressure: pressure
// 0 collapses only at stability ≤ 10, pressure 1 collapses at ≤ 10 + 20 =
// 30. The threshold MOVES, deliberately, rather than losing pressure only
// adding roughness to a fixed-threshold collapse — a faction at 25
// stability that's being routed is already collapsing, while one at 25 at
// peace is merely in crisis.
const COLLAPSE_PRESSURE_THRESHOLD_RANGE = 20
const ABSORPTION_TRANSFER_RATE = 0.3
// #112: a smooth handoff and a chaotic collapse used to transfer faction
// state identically. Even a total-chaos collapse (roughness 1) still
// transfers at least this fraction of the base rate — a rougher collapse
// scatters more of what's left, but never scatters everything.
const ROUGHNESS_RATE_FLOOR = 0.5
// #207: flat addition to a collapse's own stability-derived roughness when
// the faction was already carrying WAKE_CRISIS_THRESHOLD+ unresolved
// wakes — deliberately additive, not a separate multiplier, so a collapse
// that was already maximally chaotic on stability alone (roughness 1)
// doesn't need this to do anything (clamp keeps it at 1), and a merely
// borderline collapse gets pushed meaningfully rougher rather than barely.
const WAKE_CRISIS_ROUGHNESS_BUMP = 0.25
// Losing a war makes a collapse messier: a faction going down while its
// armies are being beaten in the field scatters more of what's left. The
// bump scales with losing pressure (0-1), so a faction that's winning its
// wars gets no bump at all and one being routed gets the full quarter —
// same scale as the wake-crisis bump, deliberately, since a collapse
// mid-rout is the same tier of chaos as a collapse mid-crisis.
const WAR_MOMENTUM_ROUGHNESS_BUMP = 0.25

export interface FactionCollapseDecision {
  collapses: boolean
  transferResources: number
  transferMilitary: number
  /** 0-1. How chaotic this specific collapse was — how far stability
   * crashed past COLLAPSE_STABILITY_THRESHOLD rather than just barely
   * tipping over it. Scales both this decision's own transfer rate and
   * decideFactionFounding's inheritance rate below, so a faction that
   * cratered to 0 stability hands off less than one that collapsed right
   * at the threshold. */
  roughness: number
}

/** 0 right at the threshold (smoothest possible collapse), 1 once stability
 * has crashed all the way to 0 (total chaos). */
function computeCollapseRoughness(stability: number): number {
  const effectiveStability = Number.isFinite(Number(stability)) ? Number(stability) : COLLAPSE_STABILITY_THRESHOLD
  return clamp((COLLAPSE_STABILITY_THRESHOLD - effectiveStability) / COLLAPSE_STABILITY_THRESHOLD, 0, 1)
}

/**
 * Pure — 0-1 losing pressure for one war participant. War.momentum is
 * positive for attacker advantage and negative for defender advantage, so
 * an attacker's losing pressure is the negative momentum and a defender's
 * is the positive — normalized by the 100-point momentum scale. A faction
 * that's winning (or in a stalemate) exerts zero pressure on its own
 * collapse; only losing bleeds inward.
 */
export function decideWarLosingPressure(momentum: number, side: string): number {
  const losing = side === 'ATTACKER' ? Math.max(0, -momentum) : Math.max(0, momentum)
  return clamp(losing / 100, 0, 1)
}

// A faction that bottoms out doesn't just sit at LOW forever — past a
// deeper crisis point it stops existing as an independent actor. If it has
// a rival on record, that rival absorbs a slice of what's left; otherwise
// it founds a successor (see decideFactionFounding below).
//
// The crisis point itself moves: collapse happens when stability falls at
// or below COLLAPSE_STABILITY_THRESHOLD + 20 × losing pressure (pressure
// clamped 0-1), so a faction being routed in the field collapses at up to
// 30 stability while a faction at peace holds on until 10. A
// pressure-triggered collapse above the base threshold reads as smooth on
// the stability axis (computeCollapseRoughness clamps to 0 there) — the
// war bump below still marks it as a messy one.
/** Pure decision function — no DB access, safe to unit test directly. */
export function decideFactionCollapse(faction: {
  stability: number
  resources: number
  military: number
  /** #207: how many of this faction's ActiveWake rows are still unresolved
   * — a faction hitting the collapse threshold while already carrying
   * WAKE_CRISIS_THRESHOLD+ unresolved wakes is plausibly mid-crisis, not a
   * coincidence, so this collapse scatters more of what's left rather than
   * being independently smooth. Undefined/0 is untouched, identical to
   * pre-#207 behavior. */
  activeWakeCount?: number
  /**
   * 0-1 losing pressure from this faction's active wars (see
   * decideWarLosingPressure) — the worst across all its participations.
   * Two effects: a faction collapsing while its armies are being beaten
   * in the field goes down messier (the war bump below), AND the collapse
   * threshold itself moves up with pressure (see
   * COLLAPSE_PRESSURE_THRESHOLD_RANGE) — being routed IS a collapse
   * signal, not just a roughness one. Undefined/0 is untouched,
   * identical to the pre-war-momentum behavior.
   */
  warLosingPressure?: number
}): FactionCollapseDecision {
  // The threshold moves with losing pressure — NOT the roughness. A
  // faction at 25 stability being routed (pressure 1) is at or below the
  // 30 effective threshold and collapses; the same faction at peace
  // (pressure 0, threshold 10) is merely in crisis. Pressure clamped 0-1,
  // the same clamp the war bump below applies.
  const losingPressure = clamp(Number(faction.warLosingPressure ?? 0), 0, 1)
  const collapseThreshold = COLLAPSE_STABILITY_THRESHOLD + COLLAPSE_PRESSURE_THRESHOLD_RANGE * losingPressure
  if (faction.stability > collapseThreshold) {
    return { collapses: false, transferResources: 0, transferMilitary: 0, roughness: 0 }
  }
  const baseRoughness = computeCollapseRoughness(faction.stability)
  const wakeBump = Number(faction.activeWakeCount) >= WAKE_CRISIS_THRESHOLD ? WAKE_CRISIS_ROUGHNESS_BUMP : 0
  const warBump = losingPressure * WAR_MOMENTUM_ROUGHNESS_BUMP
  const roughness = clamp(baseRoughness + wakeBump + warBump, 0, 1)
  const effectiveRate = ABSORPTION_TRANSFER_RATE * (1 - roughness * (1 - ROUGHNESS_RATE_FLOOR))
  return {
    collapses: true,
    transferResources: Math.round(faction.resources * effectiveRate),
    transferMilitary: Math.round(faction.military * effectiveRate),
    roughness,
  }
}

const SUCCESSOR_INHERITANCE_RATE = 0.4
// Deliberately NOT a fraction of the collapsed faction's stability — that
// value is at or below COLLAPSE_STABILITY_THRESHOLD by definition, so
// inheriting a percentage of it would found a successor already in crisis,
// which would immediately re-collapse next tick. A successor state starts
// humbled but functional, not stillborn.
const SUCCESSOR_STARTING_STABILITY = 40

export interface FactionFoundingDecision {
  name: string
  resources: number
  stability: number
  military: number
}

// A collapsing faction with no rival to absorb it doesn't just vanish — a
// smaller successor rises from the wreckage instead, carrying forward only
// a fraction of its predecessor's wealth and military capacity.
/** Pure decision function — no DB access, safe to unit test directly. */
export function decideFactionFounding(collapsedFaction: {
  name: string
  resources: number
  military: number
  /** 0-1, from decideFactionCollapse's roughness (#112) — how chaotic the
   * collapse that spawned this successor was. Defaults to 0 (smoothest,
   * matching the original flat-rate behavior) when omitted. */
  roughness?: number
}): FactionFoundingDecision {
  const roughness = Number.isFinite(Number(collapsedFaction.roughness)) ? Number(collapsedFaction.roughness) : 0
  const effectiveRate = SUCCESSOR_INHERITANCE_RATE * (1 - roughness * (1 - ROUGHNESS_RATE_FLOOR))
  return {
    name: `${collapsedFaction.name} Remnant`,
    resources: Math.round(collapsedFaction.resources * effectiveRate),
    stability: SUCCESSOR_STARTING_STABILITY,
    military: Math.round(collapsedFaction.military * effectiveRate),
  }
}

// NPC motivation model: at or above this loyalty, a member's attachment to
// the faction they belonged to outweighs falling in with whoever absorbed
// it — they stay independent instead of defecting. Below it, they follow
// the absorber, matching the original unconditional behavior. Deliberately
// above NEUTRAL_DISPOSITION's 50, so an ordinary, undrifted member still
// defects by default — this only holds someone back once loyalty has
// genuinely drifted high. Set below the old 70 so the ambition-decay
// wiring (npcDispositionTick.ts's FACTION_LOST/AMBITION_FAILED ambition
// hits) can actually move members across it — a bar nothing could move
// would be a dead lever.
const LOYALTY_STAY_THRESHOLD = 60

export interface DefectionCandidate {
  id: string
  /** NPC motivation model — optional, falls back to NEUTRAL_DISPOSITION.loyalty (50) when absent. */
  loyalty?: number
}

export interface DefectionDecision {
  defectingIds: string[]
  independentIds: string[]
}

/**
 * Pure decision function — no DB access, safe to unit test directly. Who,
 * among a collapsed faction's members, actually follows the rival that
 * absorbed it vs. refuses and stays independent.
 */
export function decideDefection(members: DefectionCandidate[]): DefectionDecision {
  const defectingIds: string[] = []
  const independentIds: string[] = []
  for (const member of members) {
    const loyalty = member.loyalty ?? NEUTRAL_DISPOSITION.loyalty
    if (loyalty >= LOYALTY_STAY_THRESHOLD) {
      independentIds.push(member.id)
    } else {
      defectingIds.push(member.id)
    }
  }
  return { defectingIds, independentIds }
}

export async function tickFactions(ctx: TickContext): Promise<TickHandlerResult> {
  const factions = await ctx.db.faction.findMany({
    where: { campaignId: ctx.campaignId, isActive: true, ...rosterFactionFilter(ctx) },
    // #373: ties are edge rows now, pulled from both directions — see
    // tieGraph.ts's TIE_INCLUDE for why both sides are always included.
    include: {
      ...TIE_INCLUDE,
    },
  })

  // #79: how long each faction has held its current goal, read back from
  // the `faction.goal` events the tick has always written. No new column —
  // the world's own record of what it decided last time is what stops it
  // deciding the opposite next turn.
  //
  // A faction with no goal-change event on record has held its goal since
  // the campaign began, which is well past the commitment window, so an
  // absent entry correctly means "free to reconsider".
  //
  // Fail-soft: goal commitment is a refinement, not a correctness
  // requirement, and the faction tick ran without it for the whole life of
  // the project. Losing the read should cost the anti-thrash behaviour for
  // one turn, not the entire faction simulation.
  const turnsOnGoalByFaction = new Map<string, number>()
  try {
    const goalChangeEvents = await ctx.db.worldEvent.findMany({
      where: {
        campaignId: ctx.campaignId,
        type: 'faction.goal',
        turnNumber: { gte: ctx.turnNumber - GOAL_HISTORY_LOOKBACK_TURNS },
      },
      select: { targetId: true, turnNumber: true },
      orderBy: { turnNumber: 'desc' },
      take: GOAL_HISTORY_ROW_BACKSTOP,
    })
    for (const event of goalChangeEvents ?? []) {
      // Ordered newest-first, so the first entry per faction is its latest
      // goal change and the rest are history.
      if (turnsOnGoalByFaction.has(event.targetId)) continue
      turnsOnGoalByFaction.set(event.targetId, ctx.turnNumber - event.turnNumber)
    }
  } catch (error) {
    console.error('Could not read goal history; goals reassess without commitment this turn:', error)
  }

  // Uncapped set of every currently-active faction, used to ignore
  // relationship entries pointing at collapsed factions. relationshipTick
  // (which runs first) expires those entries each turn, but a faction that
  // collapses THIS turn, inside this very loop, leaves its rivals' entries
  // stale until next turn — so this check covers the same-tick window, and
  // the set is kept current as collapses happen below.
  const activeFactionIds = new Set(
    (
      await ctx.db.faction.findMany({
        where: { campaignId: ctx.campaignId, isActive: true },
        select: { id: true },
      })
    ).map((f) => f.id)
  )

  const changes: WorldChange[] = []

  // #199: `factions` above is a single snapshot taken before this loop
  // starts — but an earlier faction's collapse this same tick can write a
  // real absorption transfer into a LATER faction's row (the `absorber`
  // branch below). Without this, that later faction's own regular-tick
  // write — still computed from its stale pre-loop snapshot — silently
  // overwrote the transfer the instant its own turn came up, discarding it
  // with no error. Tracking the cumulative resources/military delta already
  // applied to each faction id this tick lets every faction's own turn
  // start from its real current state, however far into the loop it runs,
  // regardless of `dryRun` (so a preview stays accurate too).
  const appliedDeltaThisTick = new Map<string, { resources: number; military: number }>()

  // Population becomes load-bearing here (manpower) and flight events stop
  // being write-only (stability hit) — both read once for the whole
  // roster, not per faction. factionTick runs BEFORE migrationTick, so the
  // flight rows read are last turn's: the exodus lands politically one turn
  // after it happens, which is also the honest causal order.
  const ownedLocations = await ctx.db.location.findMany({
    where: { campaignId: ctx.campaignId, ownerFactionId: { not: null } },
    select: { id: true, ownerFactionId: true, population: true },
  })
  const populationByFaction = new Map<string, number>()
  const ownerByLocationId = new Map<string, string>()
  for (const loc of ownedLocations) {
    if (!loc.ownerFactionId) continue
    ownerByLocationId.set(loc.id, loc.ownerFactionId)
    // Null population = untracked (opt-in, see schema) — the faction gets
    // no entry and decideFactionTick keeps its legacy behavior. A tracked
    // zero stays a real zero: no bonus, never a penalty.
    if (loc.population !== null) {
      populationByFaction.set(loc.ownerFactionId, (populationByFaction.get(loc.ownerFactionId) ?? 0) + loc.population)
    }
  }
  const lastTurnFlights = await ctx.db.populationFlightEvent.findMany({
    where: { campaignId: ctx.campaignId, turnNumber: ctx.turnNumber - 1 },
    select: { fromLocationId: true },
  })
  const emptiedByFaction = new Map<string, string[]>()
  for (const flight of lastTurnFlights) {
    const ownerId = ownerByLocationId.get(flight.fromLocationId)
    if (!ownerId) continue
    emptiedByFaction.set(ownerId, [...(emptiedByFaction.get(ownerId) ?? []), flight.fromLocationId])
  }

  // War participation feeds two decisions below: a faction losing its wars
  // collapses rougher (decideFactionCollapse), and a faction at war at all
  // prefers DEFEND over starting grand projects
  // (explainFactionGoalReassessment). One batched read of every ESCALATING
  // war's participants — momentum is positive for attacker advantage,
  // negative for defender advantage, so each side's losing pressure is the
  // momentum running against it (see decideWarLosingPressure). tickWars
  // runs AFTER tickFactions, so this is last turn's momentum — the honest
  // causal order, same one-tick lag the flight rows above already accept.
  const factionIdsAtWar = new Set<string>()
  const warLosingPressureByFaction = new Map<string, number>()
  const activeWars = await ctx.db.war.findMany({
    where: { campaignId: ctx.campaignId, status: 'ESCALATING' },
    select: { momentum: true, participants: { select: { factionId: true, side: true } } },
  })
  for (const war of activeWars) {
    for (const p of war.participants) {
      factionIdsAtWar.add(p.factionId)
      const pressure = decideWarLosingPressure(war.momentum, p.side)
      if (pressure > (warLosingPressureByFaction.get(p.factionId) ?? 0)) {
        warLosingPressureByFaction.set(p.factionId, pressure)
      }
    }
  }

  // What each leader has heard of the others (hearsay.ts).
  const believes = await whatLeadersBelieve(ctx, await ctx.db.nPC.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true, factionRole: 'LEADER', factionId: { in: factions.map((f) => f.id) } },
    select: { id: true, factionId: true }, orderBy: [{ importance: 'desc' }, { id: 'asc' }],
  }))

  for (const rawFaction of factions) {
    const pendingDelta = appliedDeltaThisTick.get(rawFaction.id)
    const faction = pendingDelta
      ? {
          ...rawFaction,
          resources: clamp(rawFaction.resources + pendingDelta.resources, 0, 100),
          military: clamp(rawFaction.military + pendingDelta.military, 0, 100),
        }
      : rawFaction

    const next = decideFactionTick({
      ...faction,
      totalPopulation: populationByFaction.get(faction.id),
    })
    const relationships = factionTies(faction)
    // #207: previously nothing anywhere counted a faction's currently-
    // unresolved wakes for any purpose — read once per faction here so both
    // decideFactionCollapse (roughness) and decideFactionGoalReassessment
    // (goal override) below can react to it.
    const activeWakeCount = await ctx.db.activeWake.count({
      where: { affectedFactionId: faction.id, resolvedAt: null },
    })
    const warLosingPressure = warLosingPressureByFaction.get(faction.id)
    const collapse = decideFactionCollapse({ ...next, activeWakeCount, warLosingPressure })

    if (collapse.collapses) {
      // #103: recorded before anything else so tickWake (later in this same
      // pass) can look up this collapse's real roughness instead of
      // assuming a default for a wake it didn't compute itself.
      ctx.collapseRoughnessByFactionId?.set(faction.id, collapse.roughness)

      const rivalId = findRivalId(relationships)
      const absorber = rivalId ? await ctx.db.faction.findUnique({ where: { id: rivalId } }) : null

      // Read before anybody is moved: this is who it fell around.
      const [led] = await ctx.db.nPC.findMany({
        where: { factionId: faction.id, isAlive: true, factionRole: 'LEADER' }, select: { id: true }, orderBy: { id: 'asc' }, take: 1,
      })

      let successorName: string | null = null

      if (absorber?.isActive) {
        // NPC motivation model: not every member automatically defects to
        // whoever absorbed their faction — loyalty (drifted per-NPC, see
        // npcDispositionTick.ts) decides who follows and who refuses and
        // goes independent instead. This read runs regardless of dryRun
        // (it's just a read); only the writes below are gated.
        // #321/#327: isAlive missing here, unlike every sibling roster
        // query in this tick pipeline (leadershipTick.ts, npcDispositionTick.ts,
        // migrationTick.ts, npcSocietyTick.ts, wakeTick.ts, informationTick.ts) —
        // without it, a dead NPC still nominally attached to the collapsing
        // faction gets reassigned below based on a frozen, no-longer-updating
        // disposition value from the moment of death.
        const members = await ctx.db.nPC.findMany({
          where: { factionId: faction.id, isAlive: true },
          select: { id: true, disposition: true },
        })
        const defection = decideDefection(members.map((m) => ({ id: m.id, loyalty: parseDisposition(m.disposition)?.loyalty })))

        if (!ctx.dryRun) {
          await ctx.db.faction.update({
            where: { id: absorber.id },
            data: {
              resources: clamp(absorber.resources + collapse.transferResources, 0, 100),
              military: clamp(absorber.military + collapse.transferMilitary, 0, 100),
            },
          })

          // Members defect to whoever absorbed their faction — demoted to
          // MEMBER regardless of prior role, since the absorbing faction
          // already has its own leadership; tickFactionLeadership will fill
          // any resulting gap there if it somehow doesn't. A member whose
          // loyalty held (see decideDefection) stays independent instead.
          if (defection.defectingIds.length > 0) {
            await ctx.db.nPC.updateMany({
              where: { id: { in: defection.defectingIds } },
              data: { factionId: absorber.id, factionRole: 'MEMBER' },
            })
          }
          if (defection.independentIds.length > 0) {
            await ctx.db.nPC.updateMany({
              where: { id: { in: defection.independentIds } },
              data: { factionId: null, factionRole: null },
            })
          }

          // Territory follows the same fate as the members — the absorber
          // takes it all, and nothing stays contested against an owner that
          // no longer exists.
          await ctx.db.location.updateMany({
            where: { ownerFactionId: faction.id },
            data: { ownerFactionId: absorber.id, isContested: false },
          })
        }

        // #199: record the transfer regardless of dryRun — if absorber.id
        // hasn't had its own turn in this loop yet, this is what lets that
        // turn start from the real post-absorption state instead of
        // clobbering it (see the appliedDeltaThisTick declaration above).
        const existingDelta = appliedDeltaThisTick.get(absorber.id) ?? { resources: 0, military: 0 }
        appliedDeltaThisTick.set(absorber.id, {
          resources: existingDelta.resources + collapse.transferResources,
          military: existingDelta.military + collapse.transferMilitary,
        })
      } else {
        // No rival to absorb it — a smaller successor rises from the
        // wreckage instead of the faction simply vanishing.
        const successor = decideFactionFounding({ name: faction.name, resources: next.resources, military: next.military, roughness: collapse.roughness })
        successorName = successor.name

        if (!ctx.dryRun) {
          // #400: decideFactionFounding derives the successor's name from
          // the predecessor's, so two collapses of similarly-named factions
          // — or a re-run of a partially-applied turn — can genuinely
          // collide with Phase 1b's case-insensitive Faction.name
          // constraint. Uncaught, that P2002 rolls back the ENTIRE tick
          // transaction: every other handler's work for that turn, lost
          // because one faction's remnant needed a different name.
          let createdSuccessor
          try {
            createdSuccessor = await ctx.db.faction.create({
            data: {
              campaignId: ctx.campaignId,
              name: successor.name,
              resources: successor.resources,
              stability: successor.stability,
              military: successor.military,
              goal: 'CONSOLIDATE',
              archetype: faction.archetype,
              threatLevel: 1,
              isActive: true,
              // A player still leads the remnant if they led the predecessor —
              // the collapse is a setback for their leadership, not the end of it.
              leaderCharacterId: faction.leaderCharacterId,
              },
            })
          } catch (error) {
            if (!isUniqueConstraintViolation(error)) throw error
            createdSuccessor = await ctx.db.faction.findFirst({
              where: { campaignId: ctx.campaignId, name: { equals: successor.name, mode: 'insensitive' } },
            })
            if (!createdSuccessor) throw error
            console.warn(`  ⚠️ successor faction "${successor.name}" already exists — the remnant merges into it rather than aborting the tick`)
          }

          // Members carry over to the remnant with their existing roles —
          // it's the same people, just organized smaller.
          await ctx.db.nPC.updateMany({
            where: { factionId: faction.id },
            data: { factionId: createdSuccessor.id },
          })

          // The remnant inherits the predecessor's territory too — diminished
          // in strength, not in borders (borders erode later via rivals'
          // EXPAND ambitions, not by fiat at founding).
          await ctx.db.location.updateMany({
            where: { ownerFactionId: faction.id },
            data: { ownerFactionId: createdSuccessor.id, isContested: false },
          })
        }
      }

      if (!ctx.dryRun) {
        await ctx.db.faction.update({
          where: { id: faction.id },
          data: { resources: next.resources, stability: next.stability, military: next.military, isActive: false },
        })
      }

      changes.push({
        entityType: 'FACTION',
        entityId: faction.id,
        entityName: faction.name,
        campaignId: ctx.campaignId,
        field: 'collapsed',
        previousValue: 'active',
        newValue: absorber?.isActive ? 'absorbed' : 'succeeded',
        reason: absorber?.isActive
          ? `${faction.name} collapses under its own instability and is absorbed by ${absorber.name}`
          : `${faction.name} collapses under its own instability; ${successorName} rises from the wreckage`,
        significant: true,
        importance: 'MAJOR',
        relatedIds: [...(absorber?.isActive ? [absorber.id] : []), ...(led ? [led.id] : [])],
        // A losing war is what makes a shaken faction fall sooner.
        causes: [fell('faction.stability', [faction.id]), ...(warLosingPressure ? [warOver(faction.id)] : [])],
      })

      // Skip normal goal reassignment/stat-band logging for a faction that
      // no longer exists as an independent actor as of this tick.
      activeFactionIds.delete(faction.id)
      continue
    }

    // World Sim Phase 6: a player-led faction's goal is the player's call,
    // not the tick's — skip reassessment and leave whatever they (or the AI
    // narrating their decision through scene resolution) last set it to.
    // A rival only counts if it still exists as an active faction — see the
    // activeFactionIds comment above.
    //
    // A faction that collapsed above has no stability left to lose — this
    // is the survivors' path only. Residents fleeing its territory last
    // turn rattle it: one stability per emptied location, capped.
    const emptied = emptiedByFaction.get(faction.id) ?? []
    const flightHit =
      Math.min(emptied.length, MAX_FLIGHT_STABILITY_HIT) *
      FLIGHT_STABILITY_HIT_PER_LOCATION
    if (flightHit > 0) {
      next.stability = clamp(next.stability - flightHit, 0, 100)
    }

    const factionHasRival = hasActiveRival(relationships, activeFactionIds)
    const rivals = findRivalIds(relationships).filter((id) => activeFactionIds.has(id)).map((id) => believes(faction.id, id))
    const failing = rivals.find(seemsFailing)
    const rivalSeems = failing ? 'FAILING' : rivals.length > 0 && rivals.every(seemsSound) ? 'SOUND' : undefined
    const reassessed = faction.leaderCharacterId
      ? null
      : explainFactionGoalReassessment({
          ...next,
          goal: faction.goal,
          hasRival: factionHasRival,
          rivalSeems,
          turnsOnCurrentGoal: turnsOnGoalByFaction.get(faction.id),
          beliefVector: parseBeliefVector(faction.beliefVector),
          activeWakeCount,
          atWar: factionIdsAtWar.has(faction.id),
        })
    const nextGoal = reassessed?.goal ?? faction.goal

    if (!ctx.dryRun) {
      await ctx.db.faction.update({
        where: { id: faction.id },
        data: {
          resources: next.resources,
          stability: next.stability,
          military: next.military,
          goal: nextGoal,
        },
      })
    }

    changes.push(
      ...buildFactionChanges(ctx.campaignId, faction, next)
    )

    // The flight hit above folds into next.stability (and surfaces via
    // buildFactionChanges when it moves a band), but the band log can't
    // say WHY — this names the cause so the history reads honestly.
    if (flightHit > 0) {
      changes.push({
        entityType: 'FACTION',
        entityId: faction.id,
        entityName: faction.name,
        campaignId: ctx.campaignId,
        field: 'stability',
        previousValue: faction.stability,
        newValue: next.stability,
        reason: `${faction.name}'s stability wavers as residents flee its territory`,
        significant: true,
        importance: 'NORMAL',
        relatedIds: [...new Set(emptied)],
      })
    }

    if (nextGoal !== faction.goal) {
      changes.push({
        entityType: 'FACTION',
        entityId: faction.id,
        entityName: faction.name,
        campaignId: ctx.campaignId,
        field: 'goal',
        previousValue: faction.goal,
        newValue: nextGoal,
        reason: reassessed?.driver === 'news'
          ? failing
            ? `${faction.name} has heard that a rival is falling apart, and means to help it along`
            : `${faction.name} has heard that its rival is in the best of health, and turns to other things`
          : `${faction.name}'s circumstances shifted its priorities from ${faction.goal} to ${nextGoal}`,
        significant: true,
        importance: 'NORMAL',
        causes: reassessed ? [...GOAL_CAUSES[reassessed.driver](faction.id), ...(reassessed.driver === 'news' ? heard(...(failing ? [failing] : rivals)) : [])] : [],
      })
    }
  }

  // ── Threat decay: every THREAT_DECAY_TURNS turns, factions that won
  // nothing in the window cool off one threat level. Threat otherwise
  // ratchets up on every success and never comes down — a faction whose
  // ambitions all failed twenty turns ago reads as menacing as one that
  // just conquered a neighbor, which makes every downstream threat read
  // (mobilization, diplomacy, fear) stale. Decay needs no new table: the
  // tick's own faction.ambitionResolved events are the world's record of
  // who won what, when.
  //
  // Skipped entirely except on decay turns, so the common case pays no
  // query at all. One batched worldEvent read covers every faction in
  // the roster; the floor is the existing minimum threat of 1.
  const THREAT_DECAY_TURNS = 20
  if (ctx.turnNumber % THREAT_DECAY_TURNS === 0) {
    const decayWindowStart = ctx.turnNumber - THREAT_DECAY_TURNS
    const recentSuccesses = await ctx.db.worldEvent.findMany({
      where: {
        campaignId: ctx.campaignId,
        type: 'faction.ambitionResolved',
        newValue: 'succeeded',
        turnNumber: { gte: decayWindowStart },
        targetId: { in: factions.map((f) => f.id) },
      },
      select: { targetId: true },
    })
    const factionsWithRecentSuccess = new Set(
      recentSuccesses.map((e) => e.targetId).filter((id): id is string => id !== null)
    )
    for (const faction of factions) {
      // A faction that collapsed this tick no longer exists as an
      // independent actor — nothing left to cool off. The finite-number
      // guard is the usual validate-on-read (see parseDisposition):
      // threatLevel is a real column in production, but nothing should
      // ever write NaN off a malformed read.
      const currentThreat = Number(faction.threatLevel)
      if (!activeFactionIds.has(faction.id)) continue
      if (!Number.isFinite(currentThreat) || currentThreat <= 1) continue
      if (factionsWithRecentSuccess.has(faction.id)) continue
      const newThreatLevel = currentThreat - 1
      if (!ctx.dryRun) {
        await ctx.db.faction.update({
          where: { id: faction.id },
          data: { threatLevel: newThreatLevel },
        })
      }
      changes.push({
        entityType: 'FACTION',
        entityId: faction.id,
        entityName: faction.name,
        campaignId: ctx.campaignId,
        // Named 'threat', not the model field 'threatLevel', so the
        // resulting WorldEvent reads faction.threat — distinct from a
        // direct write to the underlying column.
        field: 'threat',
        previousValue: currentThreat,
        newValue: newThreatLevel,
        reason: `${faction.name}'s menace fades after ${THREAT_DECAY_TURNS} quiet turns with no grand triumphs`,
        significant: false,
        importance: 'MINOR',
      })
    }
  }

  return { changes }
}

// A field is only "significant" (worth a history entry) when it crosses a
// LOW/MEDIUM/HIGH band boundary — small +/-1..4 nudges every tick would
// otherwise flood the log.
function buildFactionChanges(
  campaignId: string,
  faction: Faction,
  next: FactionTickDecision
): WorldChange[] {
  const changes: WorldChange[] = []
  const fields: Array<{ key: keyof FactionTickDecision; label: string; prev: number }> = [
    { key: 'resources', label: 'resources', prev: faction.resources },
    { key: 'stability', label: 'stability', prev: faction.stability },
    { key: 'military', label: 'military', prev: faction.military },
  ]

  for (const field of fields) {
    const prevBand = band(field.prev)
    const nextBand = band(next[field.key])
    if (prevBand === nextBand) continue

    changes.push({
      entityType: 'FACTION',
      entityId: faction.id,
      entityName: faction.name,
      campaignId,
      field: field.label,
      previousValue: field.prev,
      newValue: next[field.key],
      reason: `${faction.name}'s ${field.label} moved from ${prevBand} to ${nextBand} while pursuing ${faction.goal}`,
      significant: true,
      importance: nextBand === 'LOW' ? 'MAJOR' : 'NORMAL',
    })
  }

  return changes
}
