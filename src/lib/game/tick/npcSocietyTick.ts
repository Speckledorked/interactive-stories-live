// src/lib/game/tick/npcSocietyTick.ts
// Phase 9 — NPC society. Faction-level politics (relationshipTick.ts,
// factionTick.ts) is rich; individual NPCs had none of that texture of
// their own. This gives major NPCs (see MAJOR_IMPORTANCE_THRESHOLD)
// relationships to EACH OTHER, derived from — and consistent with — the
// faction politics that already exist:
//
//   social ties   — colleagues in the same faction are allies; members of
//                   rival/allied factions inherit that stance personally.
//                   Mirrors relationshipTick.ts's shape and philosophy,
//                   scoped to NPC pairs instead of faction pairs.
//   joint schemes — when two allied NPCs' independently-paced schedules
//                   both land on "acting" the same turn, they start
//                   working together on something concrete: a real Clock,
//                   tagged with both their ids. It rides the EXISTING
//                   generic clock advance/completion machinery
//                   (worldTurn.ts's advanceClocks, stateUpdater.ts's
//                   checkAndResolveCompletedClocks) — no new advancement
//                   logic needed, same as faction ambition clocks.
//
// Unaffiliated NPCs (no faction — a lone wolf, an independent operator)
// get a second, independent signal: their home turf. Two unaffiliated NPCs
// who share it are grounded in something real about the fiction — sharing
// territory — which reads as community (ALLY) between ordinary NPCs, or
// turf rivalry (RIVAL) between two PbtA-style "threats" (NPC.threat set —
// predators competing for the same ground). One threat, one not: no clean
// signal, stays NEUTRAL. This is a second opinion, not a fallback guess —
// it only ever fires when the faction-derived signal (decideNpcSocialTie)
// has nothing to say, i.e. at least one side has no faction.
//
// #420 changed where "home turf" comes from. It used to be
// `stableHash(id) % locations` and nothing else, described here as the
// formula npcTick.ts uses — which was wrong: npcTick reads
// `npc.currentLocation` first and only hashes when the NPC is anchored
// nowhere. So this file placed NPCs somewhere the rest of the engine
// didn't, and "shared turf" was usually a modular-arithmetic coincidence.
// deriveHomeLocation now prefers the NPC's real location and marks whether
// it had to fall back; sharesTurf trusts two real locations unconditionally
// and requires MIN_LOCATIONS_FOR_TURF_SIGNAL before believing two hashes.
//
// Runs immediately after tickNpcs in the handler order (worldTick.ts):
// joint schemes read the ties this file just wrote in the same pass (no
// lag needed — unlike relationshipTick/factionTick, this isn't a circular
// dependency, just ties-then-consequences).

import { TickContext, TickHandlerResult, WorldChange, stableHash } from './types'
import type { CauseRef } from './causes'
import { tickPairwiseTies } from './relationshipEngine'
import { edgesFromFactionRows, edgesFromNpcRows, indexTies, pairKey, tiesOf } from '../tieGraph'
import { MAJOR_IMPORTANCE_THRESHOLD, isActingPhase } from './npcTick'
import { rosterNpcFilter } from './capOrdering'

export type NpcSocialTieType = 'ALLY' | 'RIVAL' | 'NEUTRAL'

/**
 * Pure decision: what should the tie between two NPCs be, given their
 * faction affiliations and (if both are affiliated, with different
 * factions) the relationship between those factions?
 */
export function decideNpcSocialTie(
  a: { factionId: string | null },
  b: { factionId: string | null },
  factionRelationship: 'RIVAL' | 'ALLY' | 'NEUTRAL'
): NpcSocialTieType {
  if (a.factionId && a.factionId === b.factionId) return 'ALLY'
  if (!a.factionId || !b.factionId) return 'NEUTRAL'
  return factionRelationship
}

export interface HomeLocation {
  name: string
  /**
   * True when this is the NPC's REAL anchored location, false when it is
   * the hash fallback. The distinction is load-bearing — see sharesTurf.
   */
  anchored: boolean
}

/**
 * The NPC's home turf for tie-forming purposes.
 *
 * #420: this used to be `stableHash(id) % sortedLocations.length` and
 * nothing else, with a doc comment claiming it was "the exact same formula
 * npcTick.ts uses". It was not. npcTick prefers `npc.currentLocation` and
 * only falls back to the hash when the NPC is not anchored anywhere
 * (`npcTick.ts:156`), so the two files disagreed about where the same NPC
 * lived — and this one disagreed with the database, which has been
 * carrying `NPC.locationId`/`currentLocation` all along.
 *
 * That is the real defect behind the audit's "hash-collision home
 * locations". Two NPCs sharing a home is not itself a bug; it is the whole
 * signal. The bug is that the shared home was frequently a hash
 * coincidence over a handful of locations rather than a fact about the
 * world, and nothing distinguished the two.
 */
export function deriveHomeLocation(
  npc: { id: string; currentLocation?: string | null },
  sortedLocationNames: string[]
): HomeLocation | null {
  const anchored = npc.currentLocation?.trim()
  if (anchored && sortedLocationNames.includes(anchored)) {
    return { name: anchored, anchored: true }
  }
  if (sortedLocationNames.length === 0) return null
  return { name: sortedLocationNames[stableHash(npc.id) % sortedLocationNames.length], anchored: false }
}

/**
 * Below this many discovered locations, a shared HASH-DERIVED home is not
 * evidence of anything: with two locations any pair shares turf half the
 * time, and with one they always do. A real anchored location is exempt —
 * standing in the same place is a fact regardless of how small the map is.
 */
export const MIN_LOCATIONS_FOR_TURF_SIGNAL = 3

/**
 * Pure decision: do these two NPCs actually share turf, in the sense the
 * unaffiliated tie is meant to capture?
 */
export function sharesTurf(
  a: HomeLocation | null,
  b: HomeLocation | null,
  locationCount: number
): boolean {
  if (!a || !b || a.name !== b.name) return false
  if (a.anchored && b.anchored) return true
  return locationCount >= MIN_LOCATIONS_FOR_TURF_SIGNAL
}

/**
 * Pure decision: the second-opinion tie for two NPCs with no faction-derived
 * signal (see the module doc above). sameHomeLocation must already account
 * for both being non-null — pass false when either has no derivable home.
 */
export function decideUnaffiliatedTie(
  a: { threat: string | null },
  b: { threat: string | null },
  sameHomeLocation: boolean
): NpcSocialTieType {
  if (!sameHomeLocation) return 'NEUTRAL'
  const aIsThreat = !!a.threat?.trim()
  const bIsThreat = !!b.threat?.trim()
  if (aIsThreat && bIsThreat) return 'RIVAL'
  if (!aIsThreat && !bIsThreat) return 'ALLY'
  return 'NEUTRAL'
}

/** Chance per turn that a tie politics no longer supports finally fades. */
export const TIE_FADE_PCT = 20

/**
 * Pure: does this tie, which nothing in the present supports any longer,
 * fade this turn?
 *
 * A friendship or grudge that began through two factions used to vanish the
 * turn those factions changed their minds, which made it a copy of the
 * politics rather than anything personal. It now lingers for a while, long
 * enough for relationshipTick to let two leaders' history hold their
 * factions back. A seeded roll rather than a timer, because nothing records
 * WHEN the support ended.
 */
export function tieFades(npcAId: string, npcBId: string, turnNumber: number): boolean {
  return stableHash(`${pairKey(npcAId, npcBId)}:${turnNumber}:fade`) % 100 < TIE_FADE_PCT
}

export async function tickNpcSocialTies(ctx: TickContext): Promise<TickHandlerResult> {
  const [npcs, locations] = await Promise.all([
    ctx.db.nPC.findMany({
      where: { campaignId: ctx.campaignId, isAlive: true, importance: { gte: MAJOR_IMPORTANCE_THRESHOLD }, ...rosterNpcFilter(ctx) },
      // #283: importance desc is the intentional priority; the rotation
      // key breaks ties among equally-important NPCs — see capOrdering.ts.
      orderBy: [{ importance: 'desc' }, { id: 'asc' }],
      select: { id: true, name: true, factionId: true, threat: true, currentLocation: true },
    }),
    ctx.db.location.findMany({ where: { campaignId: ctx.campaignId, isDiscovered: true, world: null }, select: { name: true } }),
  ])
  const sortedLocationNames = [...new Set(locations.map((l) => l.name))].sort()

  const factionIds = [...new Set(npcs.map((n) => n.factionId).filter((id): id is string => !!id))]
  // #373: faction stances read as edges. A pair is one row, so this reads
  // every tie among the factions these NPCs belong to in a single query
  // instead of one JSON blob per faction.
  const factionTieRows = factionIds.length > 0
    ? await ctx.db.factionTie.findMany({
        where: { campaignId: ctx.campaignId, factionAId: { in: factionIds }, factionBId: { in: factionIds } },
        select: { factionAId: true, factionBId: true, type: true, since: true },
      })
    : []
  const factionRelById = indexTies(edgesFromFactionRows(factionTieRows))

  const factionRelationshipBetween = (aFactionId: string, bFactionId: string): 'RIVAL' | 'ALLY' | 'NEUTRAL' => {
    if (aFactionId === bFactionId) return 'NEUTRAL' // same-faction case handled separately by decideNpcSocialTie
    return tiesOf(factionRelById, aFactionId)[bFactionId]?.type ?? 'NEUTRAL'
  }

  // The FULL campaign roster of NPCs eligible to hold a tie — deliberately
  // uncapped and unrotated, unlike `npcs` above.
  //
  // This used to be `new Set(npcs.map(n => n.id))`, i.e. this tick's capped,
  // rotating slice. `isValidOtherId` below then read "not in this rotation"
  // as "no longer exists", so above npcCap major NPCs every world turn
  // deleted the ties of everyone the rotation happened to exclude and
  // recreated them the next time they came round — churning `since`,
  // destroying findRivalIds' longest-standing-rivalry ordering, and
  // emitting a stream of untrue "the rivalry lapses" changes. Which ties
  // survived depended on which slice the cap selected, which is precisely
  // what the roster is supposed to prevent leaking into world state.
  //
  // relationshipTick.ts has always done this correctly for factions (it
  // queries `allFactions` separately for exactly this reason); this is the
  // same shape.
  const eligibleNpcs = await ctx.db.nPC.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true, importance: { gte: MAJOR_IMPORTANCE_THRESHOLD } },
    select: { id: true },
  })
  const aliveNpcIds = new Set(eligibleNpcs.map((n) => n.id))

  // Campaign-scoped, not roster-scoped: the expire pass below has to be
  // able to SEE an edge pointing out of this tick's roster in order to end
  // it.
  const existingRows = await ctx.db.npcTie.findMany({
    where: { campaignId: ctx.campaignId },
    select: { npcAId: true, npcBId: true, type: true, since: true },
  })

  const existingEdges = edgesFromNpcRows(existingRows)
  const existingTies = indexTies(existingEdges)

  const betweenTheirFactions = (a: { factionId: string | null }, b: { factionId: string | null }): CauseRef[] =>
    a.factionId && b.factionId && a.factionId !== b.factionId
      ? [{ type: 'faction.relationship', involves: [a.factionId, b.factionId] }]
      : []

  const { changes, upserts, deletes } = tickPairwiseTies({
    campaignId: ctx.campaignId,
    entityType: 'NPC',
    entities: npcs,
    turnNumber: ctx.turnNumber,
    existingEdges,
    // Expire ties whose other NPC died, dropped below major importance, or
    // was otherwise removed from this tick's roster — without this a tie
    // to a dead NPC stays on record forever, since nothing else ever visits it.
    isValidOtherId: (otherId) => aliveNpcIds.has(otherId),
    decide: (a, b) => {
      const factionRel = a.factionId && b.factionId ? factionRelationshipBetween(a.factionId, b.factionId) : 'NEUTRAL'
      let freshType: NpcSocialTieType = decideNpcSocialTie(a, b, factionRel)

      // Second opinion for unaffiliated NPCs — only consulted when the
      // faction-derived signal has nothing to say (at least one side has
      // no faction, so decideNpcSocialTie already returned NEUTRAL).
      let viaTerritory = false
      if (freshType === 'NEUTRAL' && !a.factionId && !b.factionId) {
        const homeA = deriveHomeLocation(a, sortedLocationNames)
        const homeB = deriveHomeLocation(b, sortedLocationNames)
        const unaffiliatedType = decideUnaffiliatedTie(a, b, sharesTurf(homeA, homeB, sortedLocationNames.length))
        if (unaffiliatedType !== 'NEUTRAL') {
          freshType = unaffiliatedType
          viaTerritory = true
        }
      }

      // People outlast politics. Two unaffiliated NPCs keep the old rule:
      // their tie was only ever about sharing a place.
      if (freshType === 'NEUTRAL' && (a.factionId || b.factionId)) {
        const held = tiesOf(existingTies, a.id)[b.id]
        if (held && !tieFades(a.id, b.id, ctx.turnNumber)) freshType = held.type
      }
      return { type: freshType, meta: viaTerritory }
    },
    buildExpireChange: (n, otherId, previous) => ({
      reason: `${n.name}'s ${previous.type === 'RIVAL' ? 'rivalry' : 'alliance'} lapses — the other party is no longer part of this world's active cast`,
      significant: false,
      causes: [{ type: 'npc.isAlive', target: [otherId], newValue: ['deceased'] }],
    }),
    buildNeutralChange: (a, b, previous) => ({
      reason: `${a.name} and ${b.name} are no longer ${previous.type === 'RIVAL' ? 'rivals' : 'allies'}`,
      significant: false,
      causes: betweenTheirFactions(a, b),
    }),
    buildNewChange: (a, b, freshType, viaTerritory) => ({
      reason: viaTerritory
        ? (freshType === 'RIVAL'
            ? `${a.name} and ${b.name}, neither answering to any faction, become rivals over the same turf`
            : `${a.name} and ${b.name}, neither answering to any faction, find community sharing the same turf`)
        : a.factionId === b.factionId
          ? `${a.name} and ${b.name} stand together, serving the same cause`
          : `${a.name} and ${b.name} become ${freshType === 'RIVAL' ? 'rivals' : 'allies'} through their factions' own ${freshType === 'RIVAL' ? 'rivalry' : 'alliance'}`,
      // A new individual rivalry is worth a beat; a new same-faction/turf alliance is routine background texture.
      significant: freshType === 'RIVAL',
      causes: viaTerritory ? [] : betweenTheirFactions(a, b),
    }),
  })

  if (!ctx.dryRun) {
    for (const pair of deletes) {
      await ctx.db.npcTie.deleteMany({ where: { npcAId: pair.aId, npcBId: pair.bId } })
    }
    for (const edge of upserts) {
      await ctx.db.npcTie.upsert({
        where: { npcAId_npcBId: { npcAId: edge.aId, npcBId: edge.bId } },
        update: { type: edge.type, since: edge.since },
        create: {
          campaignId: ctx.campaignId,
          npcAId: edge.aId,
          npcBId: edge.bId,
          type: edge.type,
          since: edge.since,
        },
      })
    }
  }

  return { changes }
}

export interface JointSchemeDecision {
  shouldSpawn: boolean
  name?: string
  description?: string
  category?: string
  maxTicks?: number
  consequence?: string
  /** GM-only. Carries the two NPCs' goals, which must not reach a player. */
  gmNotes?: string
}

const JOINT_SCHEME_MAX_TICKS = 6

/**
 * Pure decision: should these two allied NPCs start a joint scheme this
 * turn? Triggers when both independently-paced schedules (see
 * isActingPhase, npcTick.ts) converge on "acting" the same turn — a
 * natural, deterministic moment for cooperation, not a random roll.
 */
export function decideJointScheme(
  a: { id: string; name: string; goals: string | null },
  b: { id: string; name: string; goals: string | null },
  turnNumber: number,
  /** Whether this pair has ever had a joint scheme — see the query in
   *  tickNpcJointSchemes for why "ever" and not "right now". */
  pairHasSchemed: boolean
): JointSchemeDecision {
  if (pairHasSchemed) return { shouldSpawn: false }
  if (!isActingPhase(a.id, turnNumber) || !isActingPhase(b.id, turnNumber)) return { shouldSpawn: false }

  const goalA = a.goals?.trim() || 'their own ends'
  const goalB = b.goals?.trim() || 'their own ends'

  // `goals` is an NPC's private strategic intent, written for the GM. One
  // in production reads "...without exposing himself as the hand behind
  // it" — a sentence whose whole point is that nobody knows it.
  //
  // Clocks default to isHidden: false, so a clock's description and
  // consequence are read by players (consequence becomes summaryPublic on
  // the timeline event, which is what the Rumors feed shows). Interpolating
  // goals into either published the scheme in the same breath as the rumor
  // that a scheme exists.
  //
  // The punctuation could not be made to work either. Goals arrive as whole
  // sentences, with their own full stops and leading capitals, so splicing
  // two of them into one sentence produced "...or his allies., and Use
  // hidden routes..." — a stray full stop and a capital mid-clause, in the
  // copy players actually read. No amount of trimming fixes that in
  // general: lowercasing the first letter would mangle a goal that opens on
  // a proper noun.
  //
  // One fix for both: the goals go to gmNotes, and the player-facing text
  // says the two are working together without saying what toward. That is
  // also the honest rumor — an onlooker sees the alliance, not the plan.
  return {
    shouldSpawn: true,
    name: `${a.name} and ${b.name} Join Forces`,
    description: `${a.name} and ${b.name}, allies, have begun working together.`,
    category: 'social',
    maxTicks: JOINT_SCHEME_MAX_TICKS,
    consequence: `Whatever ${a.name} and ${b.name} are doing together, it has taken a real step forward.`,
    gmNotes: `${a.name}'s goal: ${goalA}\n${b.name}'s goal: ${goalB}`,
  }
}

export async function tickNpcJointSchemes(ctx: TickContext): Promise<TickHandlerResult> {
  const npcs = await ctx.db.nPC.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true, importance: { gte: MAJOR_IMPORTANCE_THRESHOLD }, ...rosterNpcFilter(ctx) },
    // #283: importance desc is the intentional priority; the rotation key
    // breaks ties among equally-important NPCs — see capOrdering.ts.
      orderBy: [{ importance: 'desc' }, { id: 'asc' }],
    select: { id: true, name: true, goals: true },
  })

  const changes: WorldChange[] = []
  const npcById = new Map(npcs.map((n) => [n.id, n]))

  // Every ALLY pair on record among this turn's roster (ties were just
  // written by tickNpcSocialTies above in the same pass).
  //
  // #373: one query for the pairs themselves, rather than reading every
  // NPC's blob and de-duplicating the two copies of each pair. An edge IS
  // the pair, so `seen` is gone — there was never a second copy to skip.
  const allyRows = await ctx.db.npcTie.findMany({
    where: { campaignId: ctx.campaignId, type: 'ALLY' },
    select: { npcAId: true, npcBId: true },
  })
  // An edge is stored in id order, but a scheme is NAMED after its pair
  // ("X and Y Join Forces"), so the pair is re-ordered by roster position:
  // the more important NPC leads, exactly as when this walked the roster
  // and read each NPC's own blob. Storage order is not narrative order.
  const rosterIndex = new Map(npcs.map((n, i) => [n.id, i]))
  const allyPairs: Array<[string, string]> = allyRows
    .filter((r) => npcById.has(r.npcAId) && npcById.has(r.npcBId))
    .map((r): [string, string] =>
      rosterIndex.get(r.npcAId)! <= rosterIndex.get(r.npcBId)! ? [r.npcAId, r.npcBId] : [r.npcBId, r.npcAId]
    )
    .sort((x, y) => rosterIndex.get(x[0])! - rosterIndex.get(y[0])! || rosterIndex.get(x[1])! - rosterIndex.get(y[1])!)
  if (allyPairs.length === 0) return { changes }

  // Every scheme this campaign has ever had, resolved or not — not just
  // the live ones.
  //
  // `resolvedAt: null` used to be in this filter, which meant the guard
  // only stopped a pair running two schemes at once. The moment one
  // resolved, the same pair re-formed an identical scheme on their next
  // convergent turn: same name, same description, same consequence. At
  // maxTicks 6 that is roughly every seventh turn, forever.
  //
  // It is measurable. One live campaign of 162 turns carries fifteen
  // separate "Jason Asano and Boris Ket Lundi Join Forces" events between
  // turns 49 and 161 — the single largest source of repetition in its
  // rumor feed, and the reason the world reads as looping even though the
  // rest of the simulation is not.
  //
  // So a pair schemes once. Variety then comes from which allies pair off
  // rather than from one pair pairing off over and over, which is both
  // better reading and closer to what an alliance forming is supposed to
  // mean: if it is news every seventh turn, it was never news.
  const schemeClocks = await ctx.db.clock.findMany({
    where: { campaignId: ctx.campaignId, participantNpcIds: { isEmpty: false } },
    select: { participantNpcIds: true },
  })
  const pairHasSchemed = (aId: string, bId: string) =>
    schemeClocks.some((c) => c.participantNpcIds.includes(aId) && c.participantNpcIds.includes(bId))

  for (const [aId, bId] of allyPairs) {
    const a = npcById.get(aId)!
    const b = npcById.get(bId)!
    const decision = decideJointScheme(a, b, ctx.turnNumber, pairHasSchemed(aId, bId))
    if (!decision.shouldSpawn) continue

    if (!ctx.dryRun) {
      await ctx.db.clock.create({
        data: {
          campaignId: ctx.campaignId,
          name: decision.name!,
          description: decision.description!,
          category: decision.category!,
          maxTicks: decision.maxTicks!,
          consequence: decision.consequence!,
          gmNotes: decision.gmNotes!,
          participantNpcIds: [aId, bId],
        },
      })
    }

    changes.push({
      entityType: 'NPC', entityId: aId, entityName: a.name, campaignId: ctx.campaignId,
      field: 'jointScheme', previousValue: '(none)', newValue: decision.name!,
      reason: decision.description!,
      significant: true, importance: 'NORMAL', relatedIds: [bId],
    })
  }

  return { changes }
}
