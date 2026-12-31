// How a faction is run, one turn at a time.
//
//   Laws do what they do: to its stores, its nerve, its ranks, and to how
//     loyal each of its people is.
//   Somebody unhappy enough asks for a law, or for the end of one.
//   Somebody disloyal and ambitious enough tries to take over.
//   An NPC leader answers for themselves, and passes the laws their faction
//     needs. A player's faction waits for the player: nothing is taken from
//     them until the table has played a few scenes since it was raised.

import type { FactionLawKind } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange, band, clamp, stableHash } from './types'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { rosterFactionFilter } from './capOrdering'
import { callUp } from './levy'
import { fell, warOver, type CauseRef } from './causes'
import { LAWS, LAW_KINDS, MOST_LAWS, campOf, describePetition, feelsAbout, type Answer, type Camp } from '../laws'
import { OVERDUE_GRACE_SCENES } from '../pledges'
import { LAW_SETTLES, RULED, RuleError, answerMatter, changeLaw, followers, loyaltyOf, npcLeader, sway, type Ruled, type Ruling } from '../rule'

/** Turns a leader has to answer. */
export const TO_ANSWER = 4
/** Turns of peace after one matter before the next. */
const BETWEEN_MATTERS = 6
const PETITION_PCT = 15
const CHALLENGE_PCT = 12
const LAW_PCT = 20
const UNHAPPY = 55
const PLOTTING = 30

/** Laws wear on a faction or shore it up. Alone they neither ruin nor make one. */
const LAW_FLOOR = 25
const LAW_CEILING = 75
/** How far one law, liked or hated, can bring somebody's loyalty from even. */
const PER_LAW = 15

const roll = (turn: number, id: string, what: string) => stableHash(`${turn}:${id}:${what}`) % 100

/** Pure: a turn of living under these laws. Loyalty settles where they leave it, never past it. */
export function loyaltyDrift(loyalty: number, laws: FactionLawKind[], camp: Camp): number {
  const feeling = laws.reduce((sum, kind) => sum + feelsAbout(camp, kind), 0)
  const settles = clamp(50 + PER_LAW * feeling, 15, 85)
  if (feeling > 0 && loyalty < settles) return 1
  return feeling < 0 && loyalty > settles ? -1 : 0
}

/** Pure: a stat after one turn under these laws. */
export function underLaws(value: number, push: number): number {
  if (push > 0) return Math.max(value, Math.min(LAW_CEILING, value + push))
  return push < 0 ? Math.min(value, Math.max(LAW_FLOOR, value + push)) : value
}

/** Whether a law is worth what it takes from the stores: when they are full,
 *  or when things at home are not yet steady. */
const worthPaying = (f: Ruled, law: FactionLawKind): boolean =>
  LAWS[law].resources >= 0 || band(f.resources) === 'HIGH' || band(f.stability) !== 'HIGH'

/** Pure: the law an NPC leader would change now, and what drives them to it. */
export function decideLaw(f: Ruled, atWar: boolean): { kind: FactionLawKind; enact: boolean; causes: CauseRef[] } | null {
  const leader = npcLeader(f)
  if (!leader) return null
  const [resources, stability, military] = [band(f.resources), band(f.stability), band(f.military)]
  const has = (kind: FactionLawKind) => f.laws.some((l) => l.kind === kind)
  const poor = fell('faction.resources', [f.id])
  const shaken = fell('faction.stability', [f.id])
  const change = (kind: FactionLawKind, enact: boolean, ...causes: CauseRef[]) => ({ kind, enact, causes })

  // Stop what is doing harm.
  if (has('LIGHT_DUES') && resources === 'LOW') return change('LIGHT_DUES', false, poor)
  if (has('HEAVY_DUES') && (stability === 'LOW' || resources === 'HIGH')) return change('HEAVY_DUES', false, ...(stability === 'LOW' ? [shaken] : []))
  if (has('CALL_TO_ARMS') && !atWar && (resources === 'LOW' || military === 'HIGH')) return change('CALL_TO_ARMS', false, ...(resources === 'LOW' ? [poor] : []))
  if (has('MARTIAL_LAW') && stability === 'HIGH') return change('MARTIAL_LAW', false)
  // And what has done its work. A costly law kept for good would hold them
  // exactly where they are, with every gain going to pay for it.
  const spent = f.laws.find((l) => !worthPaying(f, l.kind) && !(atWar && l.kind === 'CALL_TO_ARMS'))
  if (spent) return change(spent.kind, false)
  if (has('CLOSED_BORDERS') && resources === 'LOW') return change('CLOSED_BORDERS', false, poor)
  if (has('OPEN_BORDERS') && stability === 'LOW') return change('OPEN_BORDERS', false, shaken)
  if (f.laws.length >= MOST_LAWS) return null

  // Then meet what is wrong, in the way they would.
  const camp = campOf(leader)
  const hard = camp === 'ORDER' || camp === 'SWORDS'
  if (atWar && military !== 'HIGH' && !has('CALL_TO_ARMS')) return change('CALL_TO_ARMS', true, warOver(f.id))
  if (stability === 'LOW' && !has(hard ? 'MARTIAL_LAW' : 'OPEN_COUNCIL')) return change(hard ? 'MARTIAL_LAW' : 'OPEN_COUNCIL', true, shaken)
  if (resources === 'LOW' && stability !== 'LOW' && !has('HEAVY_DUES')) return change('HEAVY_DUES', true, poor)
  if (resources === 'HIGH' && camp === 'COMMONS' && !has('LIGHT_DUES')) return change('LIGHT_DUES', true)
  if (camp === 'ORDER' && resources !== 'LOW' && worthPaying(f, 'CLOSED_BORDERS') && !has('CLOSED_BORDERS')) return change('CLOSED_BORDERS', true)
  if (camp === 'COFFERS' && stability !== 'LOW' && !has('OPEN_BORDERS')) return change('OPEN_BORDERS', true)
  return null
}

/** Pure: what an NPC leader says to somebody of theirs. */
export function decideAnswer(f: Ruled, matter: Ruled['matters'][number]): Answer {
  const leader = npcLeader(f)
  if (matter.kind === 'CHALLENGE') {
    if (f.resources >= 60) return 'BUY_OFF'
    return leader && campOf(leader) === 'SWORDS' && f.stability >= 50 ? 'CAST_OUT' : 'FACE'
  }
  const law = LAWS[matter.law!]
  const way = matter.repeal ? -1 : 1
  const full = f.laws.length >= MOST_LAWS && !f.laws.some((l) => l.kind === law.against)
  if (!matter.repeal && (full || !worthPaying(f, matter.law!))) return 'REFUSE'
  if ((band(f.resources) === 'LOW' && law.resources * way < 0) || (band(f.stability) === 'LOW' && law.stability * way < 0)) return 'REFUSE'
  const wanted = f.members.reduce((sum, m) => sum + way * feelsAbout(campOf(m), matter.law!) * m.importance, 0)
  return wanted > 0 ? 'GRANT' : 'REFUSE'
}

/** Past asking: they would rather have the seat. */
const wouldSeize = (m: Ruled['members'][number]) =>
  loyaltyOf(m) < PLOTTING && (parseDisposition(m.disposition) ?? NEUTRAL_DISPOSITION).ambition >= 50

/** Pure: who, if anybody, has something to ask, and what. */
export function decidePetition(f: Ruled): { npcId: string; law: FactionLawKind; repeal: boolean } | null {
  const unhappy = followers(f).filter((m) => loyaltyOf(m) < UNHAPPY && !wouldSeize(m)).sort((a, b) => loyaltyOf(a) - loyaltyOf(b) || (a.id < b.id ? -1 : 1))
  for (const npc of unhappy) {
    const camp = campOf(npc)
    const hated = f.laws.find((l) => feelsAbout(camp, l.kind) < 0)
    if (hated) return { npcId: npc.id, law: hated.kind, repeal: true }
    const missing = LAW_KINDS.find((kind) => feelsAbout(camp, kind) > 0 && !f.laws.some((l) => l.kind === kind))
    // A camp that already has a law of its own can wait for another.
    const served = f.laws.some((l) => feelsAbout(camp, l.kind) > 0)
    if (missing && !served && f.laws.length < MOST_LAWS) return { npcId: npc.id, law: missing, repeal: false }
  }
  return null
}

export async function tickPolitics(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber } = ctx
  const factions = await db.faction.findMany({
    where: { campaignId, isActive: true, ...rosterFactionFilter(ctx) },
    include: RULED,
    orderBy: { id: 'asc' },
  })
  if (factions.length === 0) return { changes: [] }
  const meta = await db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } })
  const scene = meta?.currentTurnNumber ?? 0
  const wars = await db.warParticipant.findMany({ where: { war: { campaignId, status: 'ESCALATING' } }, select: { factionId: true } })
  const recent = await db.factionMatter.findMany({
    where: { factionId: { in: factions.map((f) => f.id) }, turnSettled: { gt: turnNumber - BETWEEN_MATTERS } }, select: { factionId: true },
  })
  const changes: WorldChange[] = []

  for (const f of factions) {
    const ruling: Ruling = { db, turn: turnNumber, dryRun: ctx.dryRun }
    changes.push(...(await lawsAtWork(ctx, f)))
    for (const npc of followers(f)) {
      await sway(ruling, npc, loyaltyDrift(loyaltyOf(npc), f.laws.map((l) => l.kind), campOf(npc)))
    }
    if (!f.leaderCharacterId && !npcLeader(f)) continue

    const matter = f.matters[0]
    if (matter) {
      const waited = turnNumber - matter.turnRaised
      if (f.leaderCharacterId) {
        // A player hears of it before it can be held against them.
        if (waited >= TO_ANSWER && scene >= matter.sceneRaised + OVERDUE_GRACE_SCENES) changes.push(...(await settle(ruling, f, matter, null)))
      } else if (waited >= (matter.kind === 'CHALLENGE' ? TO_ANSWER : 1)) {
        changes.push(...(await settle(ruling, f, matter, decideAnswer(f, matter))))
      }
      continue
    }

    if (!recent.some((m) => m.factionId === f.id)) {
      const raised = await raise(ctx, f, scene)
      if (raised) {
        changes.push(raised)
        continue
      }
    }

    const newest = Math.max(-LAW_SETTLES, ...f.laws.map((l) => l.turnEnacted))
    if (f.leaderCharacterId || turnNumber - newest < LAW_SETTLES) continue
    const wants = decideLaw(f, wars.some((w) => w.factionId === f.id))
    // A new law takes somebody getting round to it. Ending a bad one does not wait.
    if (wants && (!wants.enact || roll(turnNumber, f.id, 'law') < LAW_PCT)) changes.push(...(await changeLaw({ ...ruling, causes: wants.causes }, f, wants.kind, wants.enact, true)))
  }
  await callUp(ctx, meta)
  return { changes }
}

/** The player may have settled it on the page while this turn was running. */
async function settle(ruling: Ruling, f: Ruled, matter: Ruled['matters'][number], answer: Answer | null): Promise<WorldChange[]> {
  try {
    return await answerMatter(ruling, f, matter, answer)
  } catch (error) {
    if (!(error instanceof RuleError)) throw error
    return []
  }
}

async function lawsAtWork(ctx: TickContext, f: Ruled): Promise<WorldChange[]> {
  const changes: WorldChange[] = []
  const next: Partial<Record<'resources' | 'stability' | 'military', number>> = {}
  for (const stat of ['resources', 'stability', 'military'] as const) {
    const before = f[stat]
    const after = underLaws(before, f.laws.reduce((sum, l) => sum + LAWS[l.kind][stat], 0))
    if (after === before) continue
    f[stat] = after
    next[stat] = after
    if (band(before) === band(after)) continue
    const behind = f.laws.filter((l) => LAWS[l.kind][stat] * (after - before) > 0)
    changes.push({
      entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId: ctx.campaignId, field: stat,
      previousValue: before, newValue: after,
      reason: `${f.name}'s ${stat} moved from ${band(before)} to ${band(after)} under ${behind.map((l) => LAWS[l.kind].label.toLowerCase()).join(' and ')}`,
      significant: true, importance: band(after) === 'LOW' ? 'MAJOR' : 'NORMAL',
      causes: behind.map((l) => ({ type: 'faction.lawEnacted', target: [f.id], newValue: [l.kind] })),
    })
  }
  if (!ctx.dryRun && Object.keys(next).length > 0) await ctx.db.faction.update({ where: { id: f.id }, data: next })
  return changes
}

async function raise(ctx: TickContext, f: Ruled, scene: number): Promise<WorldChange | null> {
  const { turnNumber: turn, campaignId } = ctx
  const plotter = followers(f)
    .filter(wouldSeize)
    .sort((a, b) => b.importance - a.importance || (a.id < b.id ? -1 : 1))[0]
  if (plotter && roll(turn, f.id, 'challenge') < CHALLENGE_PCT) {
    if (!ctx.dryRun) await ctx.db.factionMatter.create({ data: { factionId: f.id, npcId: plotter.id, kind: 'CHALLENGE', turnRaised: turn, sceneRaised: scene } })
    return {
      entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId, field: 'challenge',
      previousValue: f.leaderCharacter?.name ?? npcLeader(f)?.name ?? 'nobody', newValue: plotter.name,
      reason: `${plotter.name} says ${f.name} needs a new leader, and that it should be them`,
      significant: true, importance: 'MAJOR', originLocationId: plotter.locationId, relatedIds: [plotter.id],
      causes: [
        { type: 'faction.petitionRefused', involves: [f.id, plotter.id] },
        ...f.laws.filter((l) => feelsAbout(campOf(plotter), l.kind) < 0).map((l) => ({ type: 'faction.lawEnacted', target: [f.id], newValue: [l.kind] })),
        fell('faction.stability', [f.id]),
      ],
    }
  }
  const petition = roll(turn, f.id, 'petition') < PETITION_PCT ? decidePetition(f) : null
  if (!petition) return null
  const npc = f.members.find((m) => m.id === petition.npcId)!
  if (!ctx.dryRun) await ctx.db.factionMatter.create({
      data: { factionId: f.id, npcId: npc.id, kind: 'PETITION', law: petition.law, repeal: petition.repeal, turnRaised: turn, sceneRaised: scene },
    })
  return {
    entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId, field: 'petition', previousValue: 'none', newValue: petition.law,
    reason: `${npc.name} has asked ${f.name} for ${describePetition(petition.law, petition.repeal)}`,
    // Between them and whoever leads them.
    significant: false, importance: 'NORMAL', originLocationId: npc.locationId, relatedIds: [npc.id],
    causes: petition.repeal ? [{ type: 'faction.lawEnacted', target: [f.id], newValue: [petition.law] }] : [],
  }
}
