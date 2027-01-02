// A leader's word in war: starting one, ending one, and where the army goes.
//
// The same functions serve a player giving orders in a scene and NPC leaders
// suing for peace (tick/warTick.ts). A faction a
// player leads never starts, joins or leaves a war by itself.

import type { FactionLawKind, Prisma } from '@prisma/client'
import { LAWS, MOST_LAWS, campOf, type Camp } from './laws'
import { breakPacts, swear } from './pacts'
import { LAW_SETTLES, RuleError, followers, sway, type Ruled, type Ruling } from './rule'
import { canonicalPair } from './tieGraph'
import type { CauseRef } from './tick/causes'
import { band, type WorldChange } from './tick/types'
import { warExhaustionRemaining } from './tick/warExhaustion'

type Db = Prisma.TransactionClient

/** Turns before an offer that was turned down can be made again. */
const ASK_AGAIN = 3
/** How a war begun or ended lands with those who care. */
const WAR_SHOCK = 6
/** A side this far down wants out, and one this far up does not. */
const LOSING = -15
const WINNING = 25
/** Turns after which a war going nowhere has gone on long enough. */
const LONG_ENOUGH = 5

const WAR = {
  attacker: { select: { id: true, name: true, military: true, resources: true, isActive: true, leaderCharacterId: true } },
  defender: { select: { id: true, name: true, military: true, resources: true, isActive: true, leaderCharacterId: true } },
  contestedLocation: { select: { id: true, name: true } },
  participants: { include: { faction: { select: { id: true, name: true, isActive: true, isDiscovered: true } } }, orderBy: { joinedTurn: 'asc' as const } },
} satisfies Prisma.WarInclude
type AWar = Prisma.WarGetPayload<{ include: typeof WAR }>

export const warOf = (db: Db, factionId: string): Promise<AWar | null> =>
  db.war.findFirst({ where: { status: 'ESCALATING', participants: { some: { factionId } } }, include: WAR })

/** One order about wars at a time in a campaign, so no faction ends up in two. */
const oneAtATime = (db: Db, campaignId: string) => db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wars:${campaignId}`}))`

const news = (f: { id: string; name: string; campaignId: string }, field: string, previousValue: string, newValue: string, reason: string, over: Partial<WorldChange>): WorldChange => ({
  entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId: f.campaignId,
  field, previousValue, newValue, reason, significant: true, importance: 'MAJOR', ...over,
})

async function landsWith(r: Ruling, f: Ruled, feels: Partial<Record<Camp, number>>): Promise<void> {
  for (const npc of followers(f)) await sway(r, npc, WAR_SHOCK * (feels[campOf(npc)] ?? 0))
}

/** Go to war, over a place somebody holds or with somebody and no place in particular. */
export async function declareWar(r: Ruling, f: Ruled, on: { placeId: string; holderId?: string } | { factionId: string }): Promise<WorldChange[]> {
  const { db, turn } = r
  const { campaignId } = f
  await oneAtATime(db, campaignId)
  if (await warOf(db, f.id)) throw new RuleError(`${f.name} is already at war`)
  const prize = 'placeId' in on
    ? await db.location.findFirst({ where: { id: on.placeId, campaignId, world: null }, select: { id: true, name: true, ownerFactionId: true } })
    : null
  if ('placeId' in on && !prize) throw new RuleError('There is no such place to fight over')
  if (prize?.ownerFactionId === f.id) throw new RuleError(`${prize.name} is already yours`)
  const enemyId = 'factionId' in on ? on.factionId : prize!.ownerFactionId
  const enemy = enemyId ? await db.faction.findFirst({ where: { id: enemyId, campaignId, isActive: true } }) : null
  if (!enemy) throw new RuleError(prize ? `Nobody holds ${prize.name} to fight for it` : 'There is nobody there to fight')
  if ('holderId' in on && on.holderId && on.holderId !== enemy.id) throw new RuleError(`${prize!.name} has changed hands since you had word of it`)
  if (enemy.id === f.id || (enemy.leaderCharacterId && enemy.leaderCharacterId === f.leaderCharacterId)) throw new RuleError('That would be a war with yourself')
  if (band(f.military) === 'LOW') throw new RuleError(`${f.name} has too few under arms to start a war`)
  const before = await db.war.findMany({
    where: { campaignId, status: 'RESOLVED', attackerFactionId: { in: [f.id, enemy.id] }, defenderFactionId: { in: [f.id, enemy.id] } },
    select: { attackerFactionId: true, defenderFactionId: true, resolvedTurn: true, outcome: true },
  })
  if (warExhaustionRemaining(before, f.id, enemy.id, turn) > 0) throw new RuleError(`It is too soon after your last war with ${enemy.name}. Your people will not follow you into another yet`)

  const pair = canonicalPair(f.id, enemy.id)!
  const between = { factionAId: pair.aId, factionBId: pair.bId }
  const tie = await db.factionTie.findUnique({ where: { factionAId_factionBId: between } })
  if (tie?.type !== 'RIVAL') {
    await db.factionTie.upsert({
      where: { factionAId_factionBId: between }, update: { type: 'RIVAL', since: turn }, create: { campaignId, ...between, type: 'RIVAL', since: turn },
    })
  }
  // Turning on an ally sits badly with those who think a word is a word.
  await landsWith(r, f, { SWORDS: 1, COMMONS: -1, ...(tie?.type === 'ALLY' ? { ORDER: -1 } : {}) })

  const betrayal = await breakPacts(r, campaignId, f, enemy, 'it has gone to war on it')
  const because = betrayal.length > 0 ? { causes: [{ type: 'faction.pactBroken', involves: [f.id, enemy.id], within: 0 }] as CauseRef[] } : {}
  const theirs = await warOf(db, enemy.id)
  if (theirs) {
    const side = theirs.participants.find((p) => p.factionId === enemy.id)!.side === 'ATTACKER' ? 'DEFENDER' : 'ATTACKER'
    await db.warParticipant.create({ data: { warId: theirs.id, factionId: f.id, side, joinedTurn: turn } })
    const [ally, foe] = side === 'ATTACKER' ? [theirs.attacker, theirs.defender] : [theirs.defender, theirs.attacker]
    // Everybody already on that side is an enemy now, sworn to or not.
    for (const p of theirs.participants) {
      if (p.side !== side && p.factionId !== enemy.id) betrayal.push(...(await breakPacts(r, campaignId, f, p.faction, 'it has gone to war on it')))
    }
    return [...betrayal, news(f, 'warJoined', 'at peace', `at war (${side.toLowerCase()})`, `${f.name} joins the war against ${foe.name}, on the side of ${ally.name}`, {
      originLocationId: theirs.contestedLocationId, relatedIds: [ally.id, foe.id],
      causes: [...(because.causes ?? []), { type: 'faction.pactCalled', involves: [f.id, ally.id], within: 20 }, { type: 'faction.warDeclared', involves: [ally.id, foe.id] }],
    })]
  }
  await db.war.create({
    data: {
      campaignId, name: prize ? `War for ${prize.name}` : `${f.name} vs. ${enemy.name}`, startedTurn: turn,
      attackerFactionId: f.id, defenderFactionId: enemy.id, contestedLocationId: prize?.id ?? null,
      participants: { create: [{ factionId: f.id, side: 'ATTACKER', joinedTurn: turn }, { factionId: enemy.id, side: 'DEFENDER', joinedTurn: turn }] },
    },
  })
  if (prize) await db.location.update({ where: { id: prize.id }, data: { isContested: true } })
  return [...betrayal, news(f, 'warDeclared', 'at peace', 'at war', `${f.name} declares war on ${enemy.name}${prize ? ` over ${prize.name}` : ''}`, {
    originLocationId: prize?.id ?? null, relatedIds: [enemy.id, ...(prize ? [prize.id] : [])], ...because,
  })]
}

/** Pure. Whether somebody no player leads would take peace as things stand. */
export function wouldTakePeace(them: { military: number; resources: number }, theirMomentum: number, turnsIn: number): boolean {
  if (theirMomentum <= LOSING || band(them.military) === 'LOW' || band(them.resources) === 'LOW') return true
  return theirMomentum < WINNING && turnsIn >= LONG_ENOUGH
}

/** Pure. How a war is going for one side of it. */
export const momentumFor = (war: { momentum: number; attackerFactionId: string }, factionId: string) =>
  war.attackerFactionId === factionId ? war.momentum : -war.momentum

/** Pure. Whether one side of a war may put an offer to the other this turn. */
export function mayOffer(war: { peaceOfferedById: string | null; peaceOfferedTurn: number | null; peaceRefused: boolean }, by: string, turn: number): boolean {
  return war.peaceOfferedById !== by || (war.peaceRefused && turn - (war.peaceOfferedTurn ?? 0) >= ASK_AGAIN)
}

const offered = (id: string): CauseRef => ({ type: 'faction.peaceOffered', target: [id], within: 60 })

/** Set one side's offer of peace before the other. */
export async function putOffer(r: Pick<Ruling, 'db' | 'turn' | 'dryRun'>, war: Pick<AWar, 'id' | 'campaignId' | 'contestedLocationId'>, by: { id: string; name: string }, to: { id: string; name: string }): Promise<WorldChange> {
  if (!r.dryRun) await r.db.war.update({ where: { id: war.id }, data: { peaceOfferedById: by.id, peaceOfferedTurn: r.turn, peaceRefused: false } })
  return news({ ...by, campaignId: war.campaignId }, 'peaceOffered', 'at war', 'offered', `${by.name} offers ${to.name} peace`, {
    importance: 'NORMAL', originLocationId: war.contestedLocationId, relatedIds: [to.id],
  })
}

/**
 * Ask for an end to it, or take the end that is on offer. An ally who joined
 * somebody else's war simply goes home. `agreed` is for a scene in which
 * whoever can speak for the other side said yes.
 */
export async function seekPeace(r: Ruling, f: Ruled, agreed = false): Promise<WorldChange[]> {
  const { db, turn } = r
  await oneAtATime(db, f.campaignId)
  const war = await warOf(db, f.id)
  if (!war) throw new RuleError(`${f.name} is not at war`)
  const primary = [war.attackerFactionId, war.defenderFactionId].includes(f.id)
  if (!primary) {
    const mine = war.participants.find((p) => p.factionId === f.id)!
    const [ally, foe] = mine.side === 'ATTACKER' ? [war.attacker, war.defender] : [war.defender, war.attacker]
    await db.warParticipant.delete({ where: { id: mine.id } })
    await landsWith(r, f, { COMMONS: 1, SWORDS: -1, ORDER: -1 })
    return [news(f, 'warLeft', 'at war', 'at peace', `${f.name} has left the war against ${foe.name}, and ${ally.name} to fight it`, {
      originLocationId: war.contestedLocationId, relatedIds: [ally.id, foe.id],
    })]
  }
  const them = war.attackerFactionId === f.id ? war.defender : war.attacker
  const onOffer = war.peaceOfferedById === them.id && !war.peaceRefused
  if (!onOffer && !agreed) {
    // An offer still waiting on a leader who is gone can be put to whoever leads now.
    if (!mayOffer(war, f.id, turn) && (war.peaceRefused || them.leaderCharacterId)) {
      throw new RuleError(war.peaceRefused ? `${them.name} has only just turned you down. Give it time` : `Your offer is already with ${them.name}`)
    }
    if (them.leaderCharacterId) return [await putOffer(r, war, f, them)]
    if (!wouldTakePeace(them, momentumFor(war, them.id), turn - war.startedTurn)) {
      await db.war.update({ where: { id: war.id }, data: { peaceOfferedById: f.id, peaceOfferedTurn: turn, peaceRefused: true } })
      return [news({ ...them, campaignId: f.campaignId }, 'peaceRefused', 'at war', 'refused', `${them.name} will not make peace with ${f.name}`, {
        importance: 'NORMAL', originLocationId: war.contestedLocationId, relatedIds: [f.id],
      })]
    }
  }
  await db.war.update({ where: { id: war.id }, data: { status: 'RESOLVED', outcome: 'stalemate', resolvedTurn: turn } })
  if (war.contestedLocationId) await db.location.updateMany({ where: { id: war.contestedLocationId }, data: { isContested: false } })
  await landsWith(r, f, { COMMONS: 1, SWORDS: -1 })
  return [news(f, 'peaceMade', 'at war', 'at peace', `${f.name} and ${them.name} have made peace, and each keeps what it holds`, {
    originLocationId: war.contestedLocationId, relatedIds: [them.id, ...(war.contestedLocationId ? [war.contestedLocationId] : [])],
    causes: [...(onOffer ? [offered(them.id)] : []), { type: ['faction.warDeclared'], involves: [f.id, them.id] }],
  }), await swear({ db, turn, causes: [{ type: 'faction.peaceMade', involves: [f.id, them.id], within: 0 }] }, f.campaignId, 'TRUCE', f, them)]
}

export async function refusePeace(r: Ruling, f: Ruled): Promise<WorldChange[]> {
  await oneAtATime(r.db, f.campaignId)
  const war = await warOf(r.db, f.id)
  const them = war && [war.attacker, war.defender].find((s) => s.id === war.peaceOfferedById && s.id !== f.id)
  if (!war || !them || war.peaceRefused || ![war.attackerFactionId, war.defenderFactionId].includes(f.id)) throw new RuleError('Nobody is offering you peace')
  await r.db.war.update({ where: { id: war.id }, data: { peaceRefused: true, peaceOfferedTurn: r.turn } })
  return [news(f, 'peaceRefused', 'at war', 'refused', `${f.name} will not make peace with ${them.name}`, {
    importance: 'NORMAL', originLocationId: war.contestedLocationId, relatedIds: [them.id], causes: [offered(them.id)],
  })]
}

/** Send the army somewhere of the leader's choosing, or, with null, to the fighting. */
export async function orderArmy(r: Ruling, f: Ruled, placeId: string | null): Promise<string> {
  if (!(await warOf(r.db, f.id))) throw new RuleError(`${f.name} has no army in the field while it is at peace`)
  const place = placeId ? await r.db.location.findFirst({ where: { id: placeId, campaignId: f.campaignId, world: null }, select: { name: true } }) : null
  if (placeId && !place) throw new RuleError('There is no such place to march to')
  await r.db.faction.update({ where: { id: f.id }, data: { armyOrderId: placeId } })
  return place ? `The army of ${f.name} has its orders: ${place.name}` : `The army of ${f.name} has its orders: join the fighting`
}

/** Pure. What a leader cannot do just now, and why, so nobody promises it. */
export function outOfReach(f: {
  military: number
  laws: Array<{ kind: FactionLawKind; turnEnacted: number }>
  warsAsAttacker: Array<{ resolvedTurn: number | null; outcome: string | null; defenderFactionId: string; defender: { name: string } }>
  warsAsDefender: Array<{ resolvedTurn: number | null; outcome: string | null; attackerFactionId: string; attacker: { name: string } }>
}, turn: number): string[] {
  const settled = f.laws.filter((l) => turn - l.turnEnacted >= LAW_SETTLES)
  const news = f.laws.filter((l) => !settled.includes(l)).map((l) => LAWS[l.kind].label.toLowerCase())
  const me = 'self'
  const past = [
    ...f.warsAsAttacker.map((w) => ({ ...w, attackerFactionId: me, other: w.defenderFactionId, name: w.defender.name })),
    ...f.warsAsDefender.map((w) => ({ ...w, defenderFactionId: me, other: w.attackerFactionId, name: w.attacker.name })),
  ]
  const tired = new Set(past.filter((w) => warExhaustionRemaining(past, me, w.other, turn) > 0).map((w) => w.name))
  return [
    ...(news.length > 0 ? [`end ${news.join(' or ')} yet, which only just came in`] : []),
    ...(f.laws.length >= MOST_LAWS ? ['bring in another law without ending one'] : []),
    ...(band(f.military) === 'LOW' ? ['start a war, with so few under arms'] : []),
    ...[...tired].map((name) => `go back to war with ${name} so soon after the last one`),
  ]
}

/** How the war stands, as its leader would know it. */
export interface WarRoom {
  name: string
  against: string[]
  beside: string[]
  standing: string
  army: string
  /** Where it has been sent instead of the fighting. */
  orders: string | null
  /** Whether this is theirs to end, or somebody else's they joined. */
  yours: boolean
  offer: 'THEIRS' | 'YOURS' | 'REFUSED' | null
}

export async function warRoom(db: Db, factionId: string): Promise<WarRoom | null> {
  const [war, f] = await Promise.all([
    warOf(db, factionId),
    db.faction.findUniqueOrThrow({
      where: { id: factionId }, select: { id: true, armyOrder: { select: { name: true } }, army: { include: { location: true, nextLocation: true } } },
    }),
  ])
  if (!war) return null
  const mine = war.participants.find((p) => p.factionId === f.id)!
  const named = (same: boolean) => war.participants
    .filter((p) => (p.side === mine.side) === same && p.factionId !== f.id && p.faction.isActive).map((p) => (p.faction.isDiscovered ? p.faction.name : 'somebody you do not know'))
  const going = momentumFor(war, mine.side === 'ATTACKER' ? war.attackerFactionId : war.defenderFactionId)
  const yours = [war.attackerFactionId, war.defenderFactionId].includes(f.id)
  const { army } = f
  return {
    name: war.name, against: named(false), beside: named(true), yours, orders: f.armyOrder?.name ?? null,
    standing: going >= -LOSING ? 'It is going your way.' : going <= LOSING ? 'It is going against you.' : 'Neither side has the better of it.',
    army: !army ? 'Your army is mustering.'
      : army.nextLocation ? `Your army is on the road from ${army.location.name} to ${army.nextLocation.name}.`
      : army.turnArrived !== null ? `Your army is at ${army.location.name}, in the fighting.`
      : `Your army is at ${army.location.name}.`,
    offer: !war.peaceOfferedById || !yours ? null
      : war.peaceOfferedById !== f.id ? (war.peaceRefused ? null : 'THEIRS') : war.peaceRefused ? 'REFUSED' : 'YOURS',
  }
}
