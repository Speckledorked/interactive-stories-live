// src/lib/game/tick/locationConditionTick.ts
// #109: Environmental State & Location Aging — a city sieged twice used to
// look identical, in the data model, to one that's been at peace for 20
// years. Location.conditionScore (0-100, DB-checked, see the migration)
// tracks that; this handler is what drifts it.

// roster-exempt: a place is rebuilt by whoever owns it, whether or not that
// faction is on this turn's roster.

import { TickContext, TickHandlerResult, WorldChange, band, clamp } from './types'
import { contestOver, fell, warOver } from './causes'
import { hostileGround } from '../armies'
import type { Season } from '../calendar'

const WAR_DAMAGE = 8
const CONTEST_STRAIN = 2
const PEACETIME_RECOVERY = 1
/** What an army costs a place each turn it stops there, living off it. Its own
 *  faction's ground is where it is fed from, and its allies go easier. */
const QUARTERING = { OWN: 0, FRIENDLY: 1, STRANGERS: 2, ENEMY: 3 }
// STABLE midpoint (see deriveConditionTags below) — peacetime recovery
// pulls a damaged/ruined place back toward this, never past it. An
// already-thriving location has nothing to recover FROM and just holds;
// nothing here decays a prosperous place for no reason.
const BASELINE_CONDITION = 60
// What an owner's money and hands add on top of slow natural recovery, and
// what it costs them each turn.
const REBUILD_RECOVERY = 2
const REBUILD_COST = 1
// The bottom of the STABLE band: the point where a place counts as back on
// its feet. The same bar migrationTick calls a viable place to live.
export const STABLE_MIN = 50

/**
 * Pure: which places are being rebuilt this turn, as location id to owner
 * id. An owner has to be solvent and steady itself, works on one place at a
 * time, and starts with the worst. Nobody rebuilds under siege or on
 * disputed ground.
 */
export function decideRebuilding(
  locations: Array<{ id: string; conditionScore: number; isContested: boolean; ownerFactionId?: string | null }>,
  owners: Array<{ id: string; resources: number; stability: number }>,
  locationIdsAtWar: ReadonlySet<string | null>
): Map<string, string> {
  const able = new Set(owners.filter((f) => band(f.resources) !== 'LOW' && band(f.stability) !== 'LOW').map((f) => f.id))
  const worstByOwner = new Map<string, { id: string; conditionScore: number }>()
  for (const l of locations) {
    if (!l.ownerFactionId || !able.has(l.ownerFactionId)) continue
    if (l.isContested || locationIdsAtWar.has(l.id) || l.conditionScore >= BASELINE_CONDITION) continue
    const worst = worstByOwner.get(l.ownerFactionId)
    if (!worst || l.conditionScore < worst.conditionScore || (l.conditionScore === worst.conditionScore && l.id < worst.id)) {
      worstByOwner.set(l.ownerFactionId, l)
    }
  }
  return new Map([...worstByOwner].map(([ownerId, l]) => [l.id, ownerId]))
}

/**
 * The season's nudge on condition drift — small by design (±1, the same
 * magnitude as PEACETIME_RECOVERY): winter's cold bites exposed places,
 * spring's thaw aids recovery, summer and autumn are neutral. Kept
 * separate from seasonTick's resource modifiers (a different knob on a
 * different entity) and applied in tickLocationCondition below — gated
 * there to locations already below the BASELINE_CONDITION baseline, so a
 * season never degrades a healthy place. Undefined season (ctx.season
 * absent) falls back to 0 — no season, no nudge.
 */
export const SEASON_CONDITION_MODIFIER: Record<Season, number> = {
  spring: 1,
  summer: 0,
  autumn: 0,
  winter: -1,
}

export interface ConditionDriftDecision {
  nextConditionScore: number
}

export interface ConditionDriftExplanation extends ConditionDriftDecision {
  /** Human-readable trace of which branch fired — #126, mirrors
   * FactionGoalExplanation's reasoning shape so the admin "Why?" preview
   * pattern is consistent across every entity type it covers. */
  reasoning: string[]
}

/**
 * Pure — the full condition-drift decision, WITH the reasoning trace.
 * decideConditionDrift below is a thin wrapper over this; the two can
 * never drift apart because there's only one implementation.
 *
 * seasonModifier comes from SEASON_CONDITION_MODIFIER (see above) via
 * tickLocationCondition — the season's small, closed nudge on drift.
 */
export function explainConditionDrift(
  location: { conditionScore: number },
  warPresent: boolean,
  isContested: boolean,
  seasonModifier: number = 0,
  rebuilding: boolean = false,
  quartering: number = 0
): ConditionDriftExplanation {
  let delta: number
  const reasoning: string[] = [`Current condition: ${location.conditionScore}/100.`]

  if (warPresent) {
    delta = -WAR_DAMAGE
    reasoning.push(`An ongoing war is contesting this location — taking ${WAR_DAMAGE} war damage this turn.`)
  } else if (isContested) {
    delta = -CONTEST_STRAIN
    reasoning.push(`Contested rule (no active war, but ownership is disputed) — ${CONTEST_STRAIN} points of strain this turn.`)
  } else if (location.conditionScore < BASELINE_CONDITION) {
    delta = PEACETIME_RECOVERY
    reasoning.push(`At peace and below the ${BASELINE_CONDITION}-point baseline — recovering ${PEACETIME_RECOVERY} point this turn.`)
    if (rebuilding) {
      const rebuilt = Math.min(REBUILD_RECOVERY, BASELINE_CONDITION - location.conditionScore - delta)
      delta += rebuilt
      reasoning.push(`Its owner is paying to rebuild it, adding ${rebuilt}.`)
    }
  } else {
    delta = 0
    reasoning.push(`At peace and already at or above the ${BASELINE_CONDITION}-point baseline — holding steady, nothing left to recover.`)
  }

  if (quartering > 0) {
    reasoning.push(`An army is living off the place, costing it ${quartering}.`)
    delta = Math.min(delta, 0) - quartering
  }

  if (seasonModifier !== 0) {
    reasoning.push(`Season modifier: ${seasonModifier > 0 ? '+' : ''}${seasonModifier}.`)
    delta += seasonModifier
  }

  const nextConditionScore = clamp(location.conditionScore + delta, 0, 100)
  reasoning.push(`Projected next condition: ${nextConditionScore}/100.`)

  return { nextConditionScore, reasoning }
}

export function decideConditionDrift(
  location: { conditionScore: number },
  warPresent: boolean,
  isContested: boolean,
  seasonModifier: number = 0,
  rebuilding: boolean = false,
  quartering: number = 0
): ConditionDriftDecision {
  return { nextConditionScore: explainConditionDrift(location, warPresent, isContested, seasonModifier, rebuilding, quartering).nextConditionScore }
}

export type ConditionTag = 'ABANDONED' | 'RUINED' | 'DAMAGED' | 'STABLE' | 'PROSPEROUS' | 'CONTESTED'

/**
 * The six-tag closed vocabulary decided for #109 — deliberately NOT a
 * stored column (see the migration/schema comment): derived here from
 * conditionScore + isContested so a tag can never desync from the score
 * that defines it. CONTESTED is an overlay that can accompany any band,
 * mirrored directly from Location.isContested — the one signal the engine
 * already treats as authoritative for "is this place being fought over" —
 * rather than an independently-settable tag.
 */
export function deriveConditionTags(conditionScore: number, isContested: boolean): ConditionTag[] {
  const band: ConditionTag =
    conditionScore <= 0 ? 'ABANDONED'
      : conditionScore < 25 ? 'RUINED'
      : conditionScore < 50 ? 'DAMAGED'
      : conditionScore < 75 ? 'STABLE'
      : 'PROSPEROUS'

  return isContested ? [band, 'CONTESTED'] : [band]
}

export async function tickLocationCondition(ctx: TickContext): Promise<TickHandlerResult> {
  const locations = await ctx.db.location.findMany({
    where: { campaignId: ctx.campaignId },
    select: { id: true, name: true, conditionScore: true, isContested: true, ownerFactionId: true },
  })
  if (locations.length === 0) return { changes: [] }

  // A location is "at war" when it's the contested prize of a currently
  // ESCALATING war — checked fresh each tick, after tickWars has already
  // run this turn (see TICK_HANDLERS ordering in worldTick.ts), so a war
  // that resolved this same turn no longer counts.
  const [wars, armies] = await Promise.all([
    ctx.db.war.findMany({
      where: { campaignId: ctx.campaignId, status: 'ESCALATING' },
      select: { id: true, contestedLocationId: true, participants: { select: { factionId: true, side: true } } },
    }),
    ctx.db.army.findMany({
      where: { campaignId: ctx.campaignId, nextLocationId: null },
      select: { factionId: true, warId: true, locationId: true, faction: { select: { name: true } } },
      orderBy: { factionId: 'asc' },
    }),
  ])
  const locationIdsAtWar = new Set(wars.map((w) => w.contestedLocationId))
  // Where a war is being fought the armies are the war, already counted.
  const quartered = (l: { id: string; ownerFactionId: string | null }) => locationIdsAtWar.has(l.id) ? [] : armies
    .filter((a) => a.locationId === l.id)
    .map((a) => ({ ...a, cost: QUARTERING[hostileGround(a.factionId, l.ownerFactionId, wars.find((w) => w.id === a.warId))] }))
    .filter((a) => a.cost > 0)

  const ownerIds = [
    ...new Set(
      locations.filter((l) => l.conditionScore < BASELINE_CONDITION).flatMap((l) => (l.ownerFactionId ? [l.ownerFactionId] : []))
    ),
  ]
  const owners = ownerIds.length > 0
    ? await ctx.db.faction.findMany({
        where: { campaignId: ctx.campaignId, isActive: true, id: { in: ownerIds } },
        select: { id: true, name: true, resources: true, stability: true },
      })
    : []
  // Nor does anybody rebuild around an army that is eating the place.
  const rebuilding = decideRebuilding(locations.filter((l) => quartered(l).length === 0), owners, locationIdsAtWar)

  const changes: WorldChange[] = []

  for (const location of locations) {
    const warPresent = locationIdsAtWar.has(location.id)
    const guests = quartered(location)
    // The season's nudge on drift (winter bites, spring heals) — 0 when
    // the campaign has no season in hand, and 0 when the location is
    // already at/above the BASELINE_CONDITION baseline: seasons only bite
    // places that are already struggling, so winter never degrades a
    // peaceful prosperous place for no reason. See explainConditionDrift's
    // own recovery gate — the same 60-point bar.
    const seasonModifier =
      ctx.season && location.conditionScore < BASELINE_CONDITION
        ? SEASON_CONDITION_MODIFIER[ctx.season]
        : 0
    const decision = decideConditionDrift(location, warPresent, location.isContested, seasonModifier, rebuilding.has(location.id), guests.reduce((sum, a) => sum + a.cost, 0))
    if (decision.nextConditionScore === location.conditionScore) continue

    if (!ctx.dryRun) {
      await ctx.db.location.update({
        where: { id: location.id },
        data: { conditionScore: decision.nextConditionScore },
      })
    }

    const builder = owners.find((f) => f.id === rebuilding.get(location.id))
    if (builder) {
      if (!ctx.dryRun) {
        await ctx.db.faction.update({ where: { id: builder.id }, data: { resources: builder.resources - REBUILD_COST } })
      }
      changes.push({
        entityType: 'FACTION', entityId: builder.id, entityName: builder.name, campaignId: ctx.campaignId,
        field: 'resources', previousValue: builder.resources, newValue: builder.resources - REBUILD_COST,
        reason: `${builder.name} pays to rebuild ${location.name}`,
        significant: false, importance: 'MINOR',
        causes: [fell('location_condition.conditionScore', [location.id], 60)],
      })
    }

    // Worth telling when a place an army is living off drops a rung.
    const strippedBare = guests.length > 0 && deriveConditionTags(location.conditionScore, false)[0] !== deriveConditionTags(decision.nextConditionScore, false)[0]
    // Worth telling once: the turn a broken place is fit to live in again.
    const backOnItsFeet = location.conditionScore < STABLE_MIN && decision.nextConditionScore >= STABLE_MIN

    changes.push({
      entityType: 'LOCATION_CONDITION',
      entityId: location.id,
      entityName: location.name,
      campaignId: ctx.campaignId,
      field: 'conditionScore',
      previousValue: location.conditionScore,
      newValue: decision.nextConditionScore,
      causes: warPresent
        ? [warOver(location.id)]
        : guests.length > 0
        ? [{ type: ['faction.armyPassed', 'faction.armyArrived', 'faction.battle'], involves: [location.id], within: 15 }]
        : location.isContested
          ? [contestOver(location.id)]
          : [{ type: ['faction.warResolved', 'faction.warEnded', 'faction.peaceMade'], involves: [location.id], within: 60 }],
      reason: warPresent
        ? `Ongoing war ravages ${location.name}`
        : guests.length > 0
        ? `${guests.map((a) => `The army of ${a.faction.name}`).join(' and ')} ${guests.length === 1 ? 'is' : 'are'} eating ${location.name} bare`
        : location.isContested
          ? `Contested rule strains ${location.name}`
          : backOnItsFeet
            ? builder
              ? `${builder.name} has put ${location.name} back on its feet`
              : `${location.name} is back on its feet`
            : builder
              ? `${builder.name} is rebuilding ${location.name}`
              : `${location.name} slowly recovers`,
      // A war-driven shift, or a place getting back on its feet, is significant enough for campaign
      // history/RAG — peacetime recovery and mere-contest strain are
      // routine drift, same tier as weatherTick's severity-only wobble.
      significant: warPresent || backOnItsFeet || strippedBare,
      importance: warPresent ? 'MAJOR' : 'NORMAL',
    })
  }

  return { changes }
}
