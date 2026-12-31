// src/lib/game/tick/relationshipTick.ts
// World Sim Phase 3 — factions form rivalries and alliances with each other
// based on their goals, instead of every faction acting in isolation. This
// is what makes DESTABILIZE_RIVAL a reachable goal (see
// decideFactionGoalReassessment in factionTick.ts) instead of an orphaned
// GM-only setting: a faction can only move against "a rival" once the
// simulation actually knows who that is.
//
// Deliberately scoped to RIVAL and ALLY only — a "cold" relationship layer.
// Open war is not decided here: that's warTick.ts's job (the sustained
// multi-turn War object, Phase 5), which READS these relationships — a war
// can only ignite between factions on record as RIVALs, and a war coalition
// only grows through factions on record as ALLYs. A rivalry here is
// friction and competition; warTick decides when it becomes open conflict.
//
// Runs BEFORE tickFactions in the handler order (see worldTick.ts) so it
// reads each faction's goal as of the end of the previous turn, and
// tickFactions can then read the freshly-written relationship for this same
// turn's goal reassessment. That one-tick lag avoids a same-turn circular
// dependency (relationships depend on goals; DESTABILIZE_RIVAL depends on
// relationships) without needing a two-pass tick.

import type { FactionGoal } from '@prisma/client'
import { heard, seemsFailing, whatLeadersBelieve } from './hearsay'
import { FactionRelationshipEntry, TickContext, TickHandlerResult, band } from './types'
import { warOver, type CauseRef } from './causes'
import { tickPairwiseTies } from './relationshipEngine'
import { rosterFactionFilter } from './capOrdering'
import { faithless } from '../pacts'
import { edgesFromFactionRows, pairKey as tiePairKey } from '../tieGraph'
import { BeliefVector, parseBeliefVector } from './beliefTick'

export type RelationshipType = 'RIVAL' | 'ALLY' | 'NEUTRAL'

/**
 * Pure — one tie step toward hostility. A fresh default strains the
 * debtor-creditor relationship exactly this far: ALLY -> NEUTRAL,
 * NEUTRAL -> RIVAL, RIVAL stays RIVAL (already at maximum hostility).
 */
export function strainOneStep(type: RelationshipType): RelationshipType {
  if (type === 'ALLY') return 'NEUTRAL'
  if (type === 'NEUTRAL') return 'RIVAL'
  return 'RIVAL'
}

// The entry shape itself lives in types.ts (see the note there about
// import cycles); re-exported here for existing importers.
export type { FactionRelationshipEntry }

/**
 * Why a RIVAL tie was pinned rather than decided from goals — threaded
 * through the engine's `meta` so the change reason can say so.
 */
export type RivalryPin = 'war' | 'belief' | 'betrayal'

/** Turns a broken pact makes enemies of the two sides, and turns it weighs on
 *  how whoever hears of it feels about the oathbreaker. */
const BETRAYED_FOR = 10
const SHOCKED_FOR = 5

/**
 * Two factions count as ideological enemies when their belief vectors are
 * this far apart on ANY single axis (0-100 scale, neutral 50). 28 means one
 * side sits near an extreme the other rejects — e.g. aggression 78 vs 50 —
 * not a mild disagreement. Belief drift moves ~4 per event (beliefTick),
 * so crossing this takes sustained divergence, not one bad turn.
 */
export const BELIEF_RIVALRY_DISTANCE = 28

function maxBeliefDistance(a: BeliefVector, b: BeliefVector): number {
  return Math.max(
    Math.abs(a.aggression - b.aggression),
    Math.abs(a.isolationism - b.isolationism),
    Math.abs(a.mercantilism - b.mercantilism),
    Math.abs(a.zealotry - b.zealotry)
  )
}

/**
 * Pure decision function — no DB access, safe to unit test directly.
 *
 * `stability` is each faction as the OTHER one's leader imagines it, which is
 * the truth only until they hear something else (hearsay.ts).
 */
export function decideRelationshipTick(
  a: { goal: FactionGoal; stability: number },
  b: { goal: FactionGoal; stability: number },
  opts?: {
    atWar?: boolean
    beliefA?: BeliefVector | null
    beliefB?: BeliefVector | null
    /** What the two leaders are to each other, politics aside. */
    leaderTie?: 'ALLY' | 'RIVAL'
  }
): { type: RelationshipType; pin?: RivalryPin } {
  // Blood outlasts paperwork: a pair actively shooting at each other stays
  // RIVAL no matter what the goal labels say this tick. Without the pin, a
  // war pair whose goals drift goes NEUTRAL mid-war and warTick loses the
  // RIVAL precondition its declarations and coalitions depend on.
  if (opts?.atWar) return { type: 'RIVAL', pin: 'war' }
  // Ideological distance past the threshold is enmity even without
  // competing goals — beliefs start driving diplomacy instead of just
  // decorating it. Null (never drifted) skips this check entirely, so only
  // real divergence counts; the goal/stability rules below stay the legacy
  // behavior for belief-less pairs.
  const { beliefA, beliefB } = opts ?? {}
  if (beliefA && beliefB && maxBeliefDistance(beliefA, beliefB) >= BELIEF_RIVALRY_DISTANCE) {
    return { type: 'RIVAL', pin: 'belief' }
  }
  // Two factions chasing the same finite thing (territory, wealth) are
  // natural competitors.
  //
  // Unless their leaders are friends: that will not make allies of them,
  // but it keeps competition from becoming enmity while it lasts.
  if (a.goal === b.goal && (a.goal === 'EXPAND' || a.goal === 'ENRICH')) {
    return { type: opts?.leaderTie === 'ALLY' ? 'NEUTRAL' : 'RIVAL' }
  }
  // Two factions that are both stable and both looking inward aren't
  // stepping on each other's toes — a natural non-aggression pact. Two
  // leaders with a grudge will not sign one.
  const bothInward = (a.goal === 'DEFEND' || a.goal === 'CONSOLIDATE') && (b.goal === 'DEFEND' || b.goal === 'CONSOLIDATE')
  if (bothInward && band(a.stability) !== 'LOW' && band(b.stability) !== 'LOW') {
    return { type: opts?.leaderTie === 'RIVAL' ? 'NEUTRAL' : 'ALLY' }
  }
  return { type: 'NEUTRAL' }
}

export async function tickFactionRelationships(ctx: TickContext): Promise<TickHandlerResult> {
  const factions = await ctx.db.faction.findMany({
    // #375: this tick's roster, resolved once in worldTick.ts — never a
    // per-handler capped/rotated query. See capOrdering.ts.
    where: { campaignId: ctx.campaignId, isActive: true, ...rosterFactionFilter(ctx) },
  })

  // Full campaign roster (uncapped, defunct included) for two jobs below:
  // knowing which relationship entries point at factions that no longer
  // exist as independent actors, and naming them in the change reason.
  const allFactions = await ctx.db.faction.findMany({
    where: { campaignId: ctx.campaignId },
    select: { id: true, name: true, isActive: true },
  })
  const activeFactionIds = new Set(allFactions.filter((f) => f.isActive).map((f) => f.id))
  const factionNameById = new Map(allFactions.map((f) => [f.id, f.name]))

  // #373: every tie on record for this campaign, as edges. Campaign-scoped
  // rather than restricted to this tick's roster because the expire pass
  // needs to see an edge pointing OUT of the roster in order to end it.
  const existingRows = await ctx.db.factionTie.findMany({
    where: { campaignId: ctx.campaignId },
    select: { factionAId: true, factionBId: true, type: true, since: true },
  })

  // Wars pin rivalries: any pair with an ESCALATING war between them is
  // RIVAL this tick regardless of goals (see decideRelationshipTick).
  // Participants included so coalition joiners pin too, not just the two
  // declarants. One batched read for the whole pairwise pass.
  const escalatingWars = await ctx.db.war.findMany({
    where: { campaignId: ctx.campaignId, status: 'ESCALATING' },
    select: {
      attackerFactionId: true,
      defenderFactionId: true,
      participants: { select: { factionId: true, side: true } },
    },
  })
  const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`)
  const warPairKeys = new Set<string>()
  for (const w of escalatingWars) {
    const attackers = new Set([
      w.attackerFactionId,
      ...w.participants.filter((p) => p.side === 'ATTACKER').map((p) => p.factionId),
    ])
    const defenders = new Set([
      w.defenderFactionId,
      ...w.participants.filter((p) => p.side === 'DEFENDER').map((p) => p.factionId),
    ])
    for (const a of attackers) for (const d of defenders) warPairKeys.add(pairKey(a, d))
  }

  // A default strains the debtor-creditor tie one step toward hostility
  // per tick for CASCADE_DECAY_TURNS (5) turns — matching economyTick's
  // cascade decay window. Reads the debts tickEconomy defaulted in the
  // LAST 5 turns — it runs later in TICK_HANDLERS, so this turn's
  // defaults don't exist yet. Same one-tick lag the module doc already
  // describes for goals; keyed on turnResolved (not "currently
  // DEFAULTED") so the strain persists for exactly 5 ticks per default,
  // not forever while the debt sits unresolved.
  const freshDefaults = await ctx.db.factionDebt.findMany({
    where: { campaignId: ctx.campaignId, status: 'DEFAULTED', turnResolved: { gte: ctx.turnNumber - 5 } },
    select: { debtorFactionId: true, creditorFactionId: true },
  })
  const defaultedPairKeys = new Set(freshDefaults.map((d) => pairKey(d.debtorFactionId, d.creditorFactionId)))

  // A leader shown up in a lie about somebody's strength strains things with
  // whoever they lied about, and with every leader they had fooled.
  const caught = await ctx.db.lie.findMany({
    where: {
      campaignId: ctx.campaignId, kind: { in: ['FACTION_WEAK', 'FACTION_STRONG'] },
      caughtTurn: { gte: ctx.turnNumber - 5 }, liar: { factionId: { not: null }, factionRole: 'LEADER' },
    },
    select: {
      id: true, factionId: true, liar: { select: { id: true, factionId: true } },
      hearers: { where: { npc: { factionRole: 'LEADER', factionId: { not: null } } }, select: { npc: { select: { factionId: true } } } },
    },
  })
  const liedPairs = new Map<string, string>()
  for (const { liar, factionId, hearers } of caught) {
    for (const other of [factionId, ...hearers.map((h) => h.npc!.factionId)]) {
      if (other && other !== liar.factionId) liedPairs.set(pairKey(liar.factionId!, other), liar.id)
    }
  }

  // How the leaders themselves stand with each other. npcSocietyTick runs
  // later in the pass, so this is last turn's answer, the same one-tick lag
  // as goals. It holds a pair at NEUTRAL only until the personal tie fades
  // (npcSocietyTick's tieFades), so it delays politics and never freezes it.
  const leaders = await ctx.db.nPC.findMany({
    where: {
      campaignId: ctx.campaignId,
      isAlive: true,
      factionRole: 'LEADER',
      factionId: { in: factions.map((f) => f.id) },
    },
    select: { id: true, factionId: true },
    orderBy: [{ importance: 'desc' }, { id: 'asc' }],
  })
  const factionByLeader = new Map<string, string>()
  const led = new Set<string>()
  for (const leader of leaders) {
    if (!leader.factionId || led.has(leader.factionId)) continue
    led.add(leader.factionId)
    factionByLeader.set(leader.id, leader.factionId)
  }
  const leaderIds = [...factionByLeader.keys()]
  const believes = await whatLeadersBelieve(ctx, leaders)
  const { betrayed, heardOf } = await faithless(ctx.db, ctx.campaignId, ctx.turnNumber, leaders)
  const betrayal = (a: string, b: string) => {
    const done = betrayed.get(tiePairKey(a, b))
    return done && done.turn >= ctx.turnNumber - BETRAYED_FOR ? done : undefined
  }
  /** Which of the two has heard that the other breaks their word. */
  const appalled = (a: string, b: string) => [[a, b], [b, a]].flatMap(([one, other]) => {
    const news = heardOf(one, other)
    return news && news.turn >= ctx.turnNumber - SHOCKED_FOR ? [{ by: one, at: other, ...news }] : []
  })[0]
  const leaderTieRows = leaderIds.length > 1
    ? await ctx.db.npcTie.findMany({
        where: { campaignId: ctx.campaignId, npcAId: { in: leaderIds }, npcBId: { in: leaderIds } },
        select: { npcAId: true, npcBId: true, type: true },
      })
    : []
  const leaderTieByPair = new Map(
    leaderTieRows.map((t) => [pairKey(factionByLeader.get(t.npcAId)!, factionByLeader.get(t.npcBId)!), t.type])
  )

  const unpaidDebt = (a: string, b: string): CauseRef[] => defaultedPairKeys.has(pairKey(a, b))
    ? [{ type: 'faction.influence', target: [a, b], direction: 'down', within: 6 }]
    : []
  const liedTo = (a: string, b: string): CauseRef[] => {
    const liar = liedPairs.get(pairKey(a, b))
    return liar ? [{ type: 'npc.caughtLying', target: [liar], within: 6 }] : []
  }
  const bothTurnedTo = (a: string, b: string): CauseRef[] => [a, b].map((id) => ({ type: 'faction.goal', target: [id] }))

  // How two factions decide about each other, on what each has heard.
  type Side = (typeof factions)[number]
  const weigh = (a: Side, b: Side, onHearsay = true) => {
    const seen = (one: Side, by: Side) => ({ goal: one.goal, stability: (onHearsay ? believes(by.id, one.id)?.stability : undefined) ?? one.stability })
    return decideRelationshipTick(seen(a, b), seen(b, a), {
      atWar: warPairKeys.has(pairKey(a.id, b.id)),
      beliefA: parseBeliefVector(a.beliefVector),
      beliefB: parseBeliefVector(b.beliefVector),
      leaderTie: leaderTieByPair.get(pairKey(a.id, b.id)),
    })
  }
  /** The news that made the difference, if any did. */
  const swayedBy = (a: Side, b: Side): CauseRef[] =>
    weigh(a, b).type === weigh(a, b, false).type ? [] : heard(believes(a.id, b.id), believes(b.id, a.id))
  /** "Vale has heard that Ash is falling apart" */
  const whoDoubts = (a: Side, b: Side) =>
    [[a, b], [b, a]].filter(([by, of]) => seemsFailing(believes(by.id, of.id))).map(([by, of]) => `${by.name} has heard that ${of.name} is falling apart`).join(', and ')

  const { changes, upserts, deletes } = tickPairwiseTies({
    campaignId: ctx.campaignId,
    entityType: 'FACTION',
    entities: factions,
    turnNumber: ctx.turnNumber,
    existingEdges: edgesFromFactionRows(existingRows),
    // A rival only counts if it still exists as an active faction —
    // nothing else ever expires a stale entry (see the module doc above).
    isValidOtherId: (otherId) => activeFactionIds.has(otherId),
    decide: (a, b) => {
      const { type, pin } = weigh(a, b)
      if (pin !== 'war' && betrayal(a.id, b.id)) return { type: 'RIVAL', meta: 'betrayal' }
      // A fresh default strains this pair one step toward hostility —
      // applied to the decided type so the engine's upsert/delete/change
      // machinery treats the strained result as the honest decision.
      if (defaultedPairKeys.has(pairKey(a.id, b.id)) || liedPairs.has(pairKey(a.id, b.id)) || appalled(a.id, b.id)) {
        return { type: strainOneStep(type), meta: pin }
      }
      return { type, meta: pin }
    },
    buildExpireChange: (f, otherId, previous) => ({
      reason: `${f.name}'s ${previous.type === 'RIVAL' ? 'rivalry' : 'alliance'} with ${factionNameById.get(otherId) || 'a defunct faction'} lapses — the other side no longer exists as an independent faction`,
      significant: true,
      causes: [{ type: 'faction.collapsed', target: [otherId] }],
    }),
    buildNeutralChange: (a, b, previous) => {
      const strained = defaultedPairKeys.has(pairKey(a.id, b.id))
      const lied = liedPairs.has(pairKey(a.id, b.id))
      const leaderTie = leaderTieByPair.get(pairKey(a.id, b.id))
      const shock = appalled(a.id, b.id)
      if (shock && previous.type === 'ALLY') {
        const [by, at] = shock.by === a.id ? [a, b] : [b, a]
        return { reason: `${by.name} no longer counts ${at.name} an ally, having heard that it broke its word`, significant: true, causes: [{ eventId: shock.eventId }] }
      }
      const news = swayedBy(a, b)
      if (!strained && !lied && news.length > 0 && previous.type === 'ALLY') {
        return {
          reason: `${a.name} and ${b.name} are no longer allies: ${whoDoubts(a, b)}`,
          significant: true,
          causes: news,
        }
      }
      if (!strained && !lied && leaderTie === previous.type) {
        return {
          reason: leaderTie === 'RIVAL'
            ? `${a.name} and ${b.name} are no longer rivals, though their leaders have not forgiven each other`
            : `${a.name} and ${b.name} are no longer allies, though their leaders are still on good terms`,
          significant: true,
          causes: bothTurnedTo(a.id, b.id),
        }
      }
      return {
        reason: strained
          ? `${a.name} and ${b.name} are no longer ${previous.type === 'RIVAL' ? 'rivals' : 'allies'} — a defaulted debt strains the relationship`
          : lied ? `${a.name} and ${b.name} are no longer allies after a lie between them came out`
          : `${a.name} and ${b.name} are no longer ${previous.type === 'RIVAL' ? 'rivals' : 'allies'}`,
        significant: true,
        causes: strained || lied ? [...unpaidDebt(a.id, b.id), ...liedTo(a.id, b.id)] : bothTurnedTo(a.id, b.id),
      }
    },
    buildNewChange: (a, b, freshType, meta) => {
      const strained = defaultedPairKeys.has(pairKey(a.id, b.id))
      const lied = liedPairs.has(pairKey(a.id, b.id))
      const shock = freshType === 'RIVAL' && !meta ? appalled(a.id, b.id) : undefined
      if (shock) {
        const [by, at] = shock.by === a.id ? [a, b] : [b, a]
        return { reason: `${by.name} has turned on ${at.name}, having heard that it broke its word`, significant: true, causes: [{ eventId: shock.eventId }] }
      }
      if (meta === 'betrayal') {
        return { reason: `${a.name} and ${b.name} are enemies over a broken oath`, significant: true, causes: [{ type: 'faction.pactBroken', involves: [a.id, b.id] }] }
      }
      const reason =
        meta === 'war'
          ? `${a.name} and ${b.name} are locked as rivals — the war between them pins the enmity regardless of shifting goals`
          : meta === 'belief'
            ? `${a.name} and ${b.name} become rivals — their beliefs have drifted too far apart`
            : lied ? `${a.name} and ${b.name} become rivals over a lie that came out`
            : `${a.name} and ${b.name} become ${freshType === 'RIVAL' ? 'rivals' : 'allies'}, both pursuing ${a.goal === b.goal ? a.goal : `${a.goal}/${b.goal}`}`
      return {
        reason: strained ? `${reason} — strained by a defaulted debt` : reason,
        significant: true,
        causes: [
          ...unpaidDebt(a.id, b.id),
          ...liedTo(a.id, b.id),
          ...(meta === 'war'
            ? [warOver(a.id, b.id)]
            : meta === 'belief'
              ? [a.id, b.id].map((id): CauseRef => ({ type: 'faction.beliefVector', target: [id] }))
              : [...bothTurnedTo(a.id, b.id), ...swayedBy(a, b)]),
        ],
      }
    },
  })

  if (!ctx.dryRun) {
    // Deletes first: a pair can only appear in one list per tick, but
    // ordering them this way keeps the write pass total rather than
    // order-dependent if that ever stops being true.
    for (const pair of deletes) {
      await ctx.db.factionTie.deleteMany({
        where: { factionAId: pair.aId, factionBId: pair.bId },
      })
    }
    for (const edge of upserts) {
      await ctx.db.factionTie.upsert({
        where: { factionAId_factionBId: { factionAId: edge.aId, factionBId: edge.bId } },
        // A tie flipping RIVAL <-> ALLY is a NEW tie, so `since` resets —
        // matching the old behaviour, where the writer overwrote the whole
        // entry with the current turn number.
        update: { type: edge.type, since: edge.since },
        create: {
          campaignId: ctx.campaignId,
          factionAId: edge.aId,
          factionBId: edge.bId,
          type: edge.type,
          since: edge.since,
        },
      })
    }
  }

  return { changes }
}
