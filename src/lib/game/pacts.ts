// What one faction swears to another: a truce, to come to each other's
// defense, or to guard a weaker neighbor. Kept or broken by what the
// simulation does, never by being mentioned.
//
// NPC leaders swear and break them in tick/pactTick.ts. A player who leads
// a faction does it in a scene or a letter (worldUpdaters/factionRule.ts),
// and nobody swears or breaks anything in their name but them.
//
// A broken pact costs trust twice over. The two sides are enemies for a
// while, and any leader the news reaches cools toward the oathbreaker and
// will not swear to them (tick/relationshipTick.ts reads `faithless`).

import type { Pact, PactKind, Prisma } from '@prisma/client'
import { feel, regardMap } from './regard'
import { RuleError, sway, followers, type Ruled, type Ruling } from './rule'
import { STANDING_MAX, STANDING_MIN } from './standing'
import { canonicalPair, pairKey } from './tieGraph'
import type { CauseRef } from './tick/causes'
import { NEUTRAL_DISPOSITION, parseDisposition } from './tick/npcDispositionTick'
import { band, type WorldChange } from './tick/types'

type Db = Prisma.TransactionClient

/** Turns each kind is sworn for. */
export const LASTS: Record<PactKind, number> = { TRUCE: 12, AID: 25, GUARANTEE: 25 }
/** Turns an oathbreaker is not trusted by whoever knows of it. */
export const FAITHLESS_FOR = 30
/** Turns an offer waits, and after which one turned down can be made again. */
export const OFFER_STANDS = 10
/** Scenes a player can leave a call for help unanswered. */
export const SILENCE_IS_NO = 3

/** "a truce", for "A and B have sworn ..." */
export const PACTS: Record<PactKind, { name: string; terms: string }> = {
  TRUCE: { name: 'a truce', terms: 'neither attacks the other' },
  AID: { name: 'a pact of mutual defense', terms: 'each comes to the other’s defense' },
  GUARANTEE: { name: 'a guarantee', terms: 'one comes to the other’s defense' },
}

export type Side = { id: string; name: string }

const news = (campaignId: string, f: Side, field: string, other: Side, kind: PactKind, reason: string, over: Partial<WorldChange> = {}): WorldChange => ({
  entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId, field,
  previousValue: other.name, newValue: kind, reason, significant: true, importance: 'NORMAL', relatedIds: [other.id], ...over,
})

export const between = (a: string, b: string): Prisma.PactWhereInput => ({ OR: [{ byFactionId: a, toFactionId: b }, { byFactionId: b, toFactionId: a }] })
const sworn = (a: string, b: string): CauseRef => ({ type: 'faction.pactMade', involves: [a, b] })

/** Pure. Whether this pact binds one side to defend the other. */
export const owesDefense = (p: Pick<Pact, 'kind' | 'byFactionId' | 'toFactionId'>, by: string, of: string): boolean =>
  (p.kind === 'AID' && [p.byFactionId, p.toFactionId].includes(by) && [p.byFactionId, p.toFactionId].includes(of) && by !== of)
  || (p.kind === 'GUARANTEE' && p.byFactionId === by && p.toFactionId === of)

export interface Temper { loyalty: number; ambition: number; selfPreservation: number }
export const temperOf = (disposition: unknown): Temper => parseDisposition(disposition) ?? NEUTRAL_DISPOSITION

/** Pure. Whether a leader breaks their word for the sake of a war they want. */
export function wouldBetray(t: Temper, easyPrey: boolean): boolean {
  if (band(t.loyalty) === 'LOW') return t.ambition >= 50
  return easyPrey && band(t.ambition) === 'HIGH' && band(t.loyalty) !== 'HIGH'
}

/** Pure. Whether a leader who has been called on comes. */
export function wouldCome(t: Temper): boolean {
  if (band(t.loyalty) === 'HIGH') return true
  return band(t.loyalty) !== 'LOW' && band(t.selfPreservation) !== 'HIGH'
}

export interface Swearer { military: number; resources: number }

/**
 * Pure. Whether a leader no player plays would swear this with somebody.
 * `kind` GUARANTEE with `giving` is them guarding the other side.
 */
export function wouldSwear(
  kind: PactKind, giving: boolean, me: Swearer, them: Swearer,
  as: { tie: 'ALLY' | 'RIVAL' | null; sharedEnemy: boolean; faithless: boolean; trusted: boolean }
): boolean {
  if (as.faithless) return false
  if (kind === 'TRUCE') return !(as.tie === 'RIVAL' && band(me.military) === 'HIGH' && band(them.military) === 'LOW')
  if (as.tie === 'RIVAL') return false
  if (kind === 'AID') return as.tie === 'ALLY' || as.sharedEnemy || as.trusted
  return giving ? (as.tie === 'ALLY' || as.trusted) && band(me.military) !== 'LOW' : band(them.military) !== 'LOW'
}

/** Pact by pact, one at a time in a campaign, so nothing is sworn twice. */
export const pactLock = (db: Db, campaignId: string) => db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pacts:${campaignId}`}))`

type Doing = Pick<Ruling, 'db' | 'turn' | 'dryRun' | 'causes'>

/** Two sides give their word. For a guarantee, `by` is who gives it. */
export async function swear(r: Doing, campaignId: string, kind: PactKind, by: Side, to: Side, over: { origin?: string | null; importance?: WorldChange['importance'] } = {}): Promise<WorldChange> {
  if (!r.dryRun) {
    const terms = { status: 'STANDING' as const, sinceTurn: r.turn, untilTurn: r.turn + LASTS[kind] }
    const held = await r.db.pact.findFirst({
      where: { campaignId, kind, status: { in: ['STANDING', 'OFFERED'] }, ...(kind === 'GUARANTEE' ? { byFactionId: by.id, toFactionId: to.id } : between(by.id, to.id)) },
    })
    if (held) await r.db.pact.update({ where: { id: held.id }, data: terms })
    else await r.db.pact.create({ data: { campaignId, kind, byFactionId: by.id, toFactionId: to.id, ...terms } })
  }
  return news(campaignId, by, 'pactMade', to, kind, kind === 'GUARANTEE'
    ? `${by.name} has sworn to defend ${to.name}`
    : `${by.name} and ${to.name} have sworn ${PACTS[kind].name}`, { originLocationId: over.origin ?? null, importance: over.importance ?? 'NORMAL', causes: r.causes ?? [] })
}

/**
 * End everything standing between two factions because one of them broke it.
 * Nothing is recorded, and nothing returned, when nothing stood.
 */
export async function breakPacts(r: Doing, campaignId: string, breaker: Side, victim: Side, how: string, only?: string): Promise<WorldChange[]> {
  const { db, turn } = r
  const held = await db.pact.findMany({ where: { campaignId, status: 'STANDING', ...(only ? { id: only } : {}), ...between(breaker.id, victim.id) }, orderBy: { sinceTurn: 'asc' } })
  if (held.length === 0) return []
  if (!r.dryRun) {
    await db.pact.updateMany({ where: { id: { in: held.map((p) => p.id) } }, data: { status: 'BROKEN', brokenById: breaker.id, turnSettled: turn } })
    const pair = canonicalPair(breaker.id, victim.id)!
    const ends = { factionAId: pair.aId, factionBId: pair.bId }
    await db.factionTie.upsert({ where: { factionAId_factionBId: ends }, update: { type: 'RIVAL', since: turn }, create: { campaignId, ...ends, type: 'RIVAL', since: turn } })
    await holdItAgainst(db, campaignId, breaker, victim)
  }
  // The heaviest of what was broken is what people talk about.
  const worst = held.find((p) => p.kind !== 'TRUCE') ?? held[0]
  return [news(campaignId, breaker, 'pactBroken', victim, worst.kind, `${breaker.name} has broken its word to ${victim.name}: ${how}`, {
    importance: 'MAJOR',
    causes: [sworn(breaker.id, victim.id), { type: 'faction.pactCalled', involves: [breaker.id, victim.id], within: 20 }, ...(r.causes ?? [])],
  })]
}

/** Where a player leads whoever broke it, the other leader takes it personally. */
async function holdItAgainst(db: Db, campaignId: string, breaker: Side, victim: Side): Promise<void> {
  const { leaderCharacter: c } = await db.faction.findUniqueOrThrow({ where: { id: breaker.id }, select: { leaderCharacter: { select: { id: true, relationships: true } } } })
  if (!c) return
  const key = { characterId_factionId: { characterId: c.id, factionId: victim.id } }
  const before = (await db.factionStanding.findUnique({ where: key }))?.value ?? 0
  const value = Math.max(STANDING_MIN, Math.min(STANDING_MAX, before - 1))
  await db.factionStanding.upsert({ where: key, create: { campaignId, characterId: c.id, factionId: victim.id, value }, update: { value } })
  const leader = await db.nPC.findFirst({ where: { factionId: victim.id, factionRole: 'LEADER', isAlive: true }, select: { id: true }, orderBy: [{ importance: 'desc' }, { id: 'asc' }] })
  if (!leader) return
  const map = { ...regardMap(c.relationships) }
  map[leader.id] = feel(map[leader.id], { trust: -35, respect: -15, tension: 25 }, `${breaker.name} broke its word to ${victim.name}`)
  await db.character.update({ where: { id: c.id }, data: { relationships: map as unknown as Prisma.InputJsonObject } })
}

export interface Betrayal { breakerId: string; turn: number; eventId?: string }

/**
 * Who each faction knows to have broken their word lately: to them, or to
 * somebody else, once the news has reached their leader.
 */
export async function faithless(db: Pick<Db, 'pact' | 'eventWitness'>, campaignId: string, turn: number, leaders: Array<{ id: string; factionId: string | null }>): Promise<{
  /** A broke faith with B, or B with A. */
  betrayed: Map<string, Betrayal>
  /** What `factionId`'s leader has heard of others doing. */
  heardOf: (factionId: string, aboutId: string) => Betrayal | undefined
}> {
  const broken = await db.pact.findMany({
    where: { campaignId, status: 'BROKEN', brokenById: { not: null }, turnSettled: { gte: turn - FAITHLESS_FOR } }, orderBy: { turnSettled: 'asc' },
    select: { byFactionId: true, toFactionId: true, brokenById: true, turnSettled: true },
  })
  const betrayed = new Map(broken.map((p) => [pairKey(p.byFactionId, p.toFactionId), { breakerId: p.brokenById!, turn: p.turnSettled! }]))
  const factionOf = new Map(leaders.flatMap((l) => (l.factionId ? [[l.id, l.factionId]] : [])))
  const told = broken.length === 0 || factionOf.size === 0 ? [] : await db.eventWitness.findMany({
    where: { campaignId, npcId: { in: [...factionOf.keys()] }, worldEvent: { type: 'faction.pactBroken', turnNumber: { gte: turn - FAITHLESS_FOR } } },
    select: { npcId: true, turnNumber: true, distortionFlavor: true, worldEvent: { select: { id: true, targetId: true } } }, orderBy: { turnNumber: 'asc' },
  })
  const heard = new Map(told
    .filter((w) => w.distortionFlavor !== 'ATTRIBUTED_WRONG')
    .map((w) => [`${factionOf.get(w.npcId!)}|${w.worldEvent.targetId}`, { breakerId: w.worldEvent.targetId, turn: w.turnNumber, eventId: w.worldEvent.id }]))
  return { betrayed, heardOf: (factionId, aboutId) => heard.get(`${factionId}|${aboutId}`) }
}

export interface PactOrder {
  action: 'OFFER' | 'ACCEPT' | 'REFUSE' | 'BREAK'
  kind?: 'TRUCE' | 'AID' | 'PROTECT_THEM' | 'PROTECT_US'
  agreed?: boolean
}

/** A player who leads a faction speaks for it. `agreed`: whoever can speak for the other side said yes in front of them. */
export async function orderPact(r: Ruling, f: Ruled, otherId: string, order: PactOrder): Promise<WorldChange[]> {
  const { db, turn } = r
  const { campaignId } = f
  await pactLock(db, campaignId)
  const them = await db.faction.findFirst({ where: { id: otherId, campaignId, isActive: true }, include: { characterStandings: { where: { characterId: f.leaderCharacterId ?? '' } }, members: { where: { isAlive: true, factionRole: 'LEADER' }, select: { id: true, factionId: true } } } })
  if (!them) throw new RuleError('There is nobody there to swear anything to')
  if (them.id === f.id) throw new RuleError('That would be a promise to yourself')

  if (order.action === 'BREAK') {
    const broken = await breakPacts(r, campaignId, f, them, 'it renounced what it had sworn')
    if (broken.length === 0) throw new RuleError(`Nothing is sworn between ${f.name} and ${them.name}`)
    for (const npc of followers(f)) if (band(temperOf(npc.disposition).loyalty) === 'HIGH') await sway(r, npc, -4)
    return broken
  }
  const waiting = await db.pact.findFirst({ where: { campaignId, status: 'OFFERED', byFactionId: them.id, toFactionId: f.id }, orderBy: { sinceTurn: 'desc' } })
  const offer: CauseRef = { type: 'faction.pactOffered', involves: [f.id, them.id], within: 60 }
  if (order.action === 'REFUSE') {
    if (!waiting) throw new RuleError(`${them.name} is not offering you anything`)
    await db.pact.update({ where: { id: waiting.id }, data: { status: 'REFUSED', turnSettled: turn } })
    return [news(campaignId, f, 'pactRefused', them, waiting.kind, `${f.name} has turned down ${them.name}’s offer of ${PACTS[waiting.kind].name}`, { causes: [offer] })]
  }
  const fighting = await db.war.findFirst({
    where: { status: 'ESCALATING', AND: [{ participants: { some: { factionId: f.id } } }, { participants: { some: { factionId: them.id } } }] }, include: { participants: true },
  })
  const side = (id: string) => fighting?.participants.find((p) => p.factionId === id)?.side
  if (fighting && side(f.id) !== side(them.id)) throw new RuleError(`${f.name} and ${them.name} are at war. Make peace first`)

  const asked = order.kind ?? waiting?.kind ?? 'TRUCE'
  const kind: PactKind = asked === 'PROTECT_THEM' || asked === 'PROTECT_US' ? 'GUARANTEE' : asked
  if (waiting && (order.action === 'ACCEPT' || waiting.kind === kind)) return [await swear({ ...r, causes: [offer] }, campaignId, waiting.kind, them, f)]
  if (order.action === 'ACCEPT' && !order.agreed) throw new RuleError(`${them.name} is not offering you anything`)

  const [by, to] = asked === 'PROTECT_US' ? [them, f] : [f, them]
  const standing = await db.pact.count({ where: { campaignId, kind, status: 'STANDING', ...(kind === 'GUARANTEE' ? { byFactionId: by.id, toFactionId: to.id } : between(f.id, them.id)) } })
  if (standing > 0) throw new RuleError(`${f.name} and ${them.name} have already sworn that`)
  if (order.agreed) return [await swear(r, campaignId, kind, by, to)]
  if (them.leaderCharacterId) {
    if (asked === 'PROTECT_US') throw new RuleError(`That is for ${them.name} to offer. Ask its leader yourself`)
    const open = await db.pact.count({ where: { campaignId, status: 'OFFERED', kind, byFactionId: f.id, toFactionId: them.id } })
    if (open > 0) throw new RuleError(`Your offer is already with ${them.name}`)
    return [await offerPact(r, campaignId, kind, f, them)]
  }
  const lately = await db.pact.count({ where: { campaignId, status: 'REFUSED', byFactionId: f.id, toFactionId: them.id, turnSettled: { gt: turn - OFFER_STANDS } } })
  if (lately > 0) throw new RuleError(`${them.name} has only just turned you down. Give it time`)
  const pair = canonicalPair(f.id, them.id)!
  const ties = await db.factionTie.findMany({ where: { campaignId, OR: [f.id, them.id].flatMap((id) => [{ factionAId: id }, { factionBId: id }]) } })
  const rivalsOf = (id: string) => ties.filter((t) => t.type === 'RIVAL').flatMap((t) => (t.factionAId === id ? [t.factionBId] : t.factionBId === id ? [t.factionAId] : []))
  const { betrayed, heardOf } = await faithless(db, campaignId, turn, them.members)
  const yes = wouldSwear(kind, asked === 'PROTECT_US', them, f, {
    tie: ties.find((t) => t.factionAId === pair.aId && t.factionBId === pair.bId)?.type ?? null,
    sharedEnemy: rivalsOf(f.id).some((id) => rivalsOf(them.id).includes(id)),
    faithless: betrayed.get(pairKey(f.id, them.id))?.breakerId === f.id || !!heardOf(them.id, f.id),
    trusted: (them.characterStandings[0]?.value ?? 0) >= 2,
  })
  if (yes) return [await swear(r, campaignId, kind, by, to)]
  await db.pact.create({ data: { campaignId, kind, byFactionId: f.id, toFactionId: them.id, status: 'REFUSED', sinceTurn: turn, untilTurn: turn, turnSettled: turn } })
  return [news(campaignId, them, 'pactRefused', f, kind, `${them.name} will not swear ${PACTS[kind].name} with ${f.name}`)]
}

/** Put an offer to a player who leads the other side. */
export async function offerPact(r: Doing, campaignId: string, kind: PactKind, by: Side, to: Side): Promise<WorldChange> {
  if (!r.dryRun) await r.db.pact.create({ data: { campaignId, kind, byFactionId: by.id, toFactionId: to.id, status: 'OFFERED', sinceTurn: r.turn, untilTurn: r.turn + OFFER_STANDS } })
  return news(campaignId, by, 'pactOffered', to, kind, kind === 'GUARANTEE' ? `${by.name} offers to defend ${to.name}` : `${by.name} offers ${to.name} ${PACTS[kind].name}`, { causes: r.causes ?? [] })
}

/** Somebody bound to come is asked to. */
export const callOn = (campaignId: string, caller: Side, owing: Side, kind: PactKind, against: Side, at: string | null): WorldChange =>
  news(campaignId, caller, 'pactCalled', owing, kind, `${caller.name} calls on ${owing.name} to come to its defense against ${against.name}, as it swore to`, {
    originLocationId: at, causes: [sworn(caller.id, owing.id), { type: ['faction.warDeclared'], involves: [caller.id, against.id] }],
  })

/** The time it was sworn for has passed, and nobody broke it. */
export const ranItsCourse = (campaignId: string, by: Side, to: Side, kind: PactKind): WorldChange =>
  news(campaignId, by, 'pactKept', to, kind, `${by.name} and ${to.name} kept ${PACTS[kind].name} to its end`, { causes: [sworn(by.id, to.id)] })

const PACT_WORDS = { byFaction: { select: { id: true, name: true, isDiscovered: true } }, toFaction: { select: { id: true, name: true, isDiscovered: true } } } as const
const MOST_PACTS = 15
/** Turns a broken pact is still talked about. */
const STILL_TALKED_OF = 15

/** One line per pact between factions the table knows of, for the storyteller. */
export async function pactsForPrompt(db: Pick<Db, 'pact'>, campaignId: string, turn: number): Promise<string[]> {
  const rows = await db.pact.findMany({
    where: {
      campaignId, byFaction: { isDiscovered: true }, toFaction: { isDiscovered: true },
      OR: [{ status: { in: ['STANDING', 'OFFERED'] } }, { status: 'BROKEN', turnSettled: { gte: turn - STILL_TALKED_OF } }],
    },
    include: PACT_WORDS, orderBy: [{ calledTurn: { sort: 'desc', nulls: 'last' } }, { sinceTurn: 'desc' }, { id: 'asc' }], take: MOST_PACTS,
  })
  return rows.map((p) => {
    const [by, to] = [p.byFaction.name, p.toFaction.name]
    const what = p.kind === 'GUARANTEE' ? `${by} swore to defend ${to}` : `${by} and ${to} swore ${PACTS[p.kind].name} (${PACTS[p.kind].terms})`
    if (p.status === 'OFFERED') return `OFFERED: ${p.kind === 'GUARANTEE' ? `${by} offers to defend ${to}` : `${by} offers ${to} ${PACTS[p.kind].name}`}, and is waiting for an answer`
    if (p.status === 'BROKEN') return `BROKEN: ${what}, and ${p.brokenById === p.byFactionId ? by : to} broke it`
    return `${what}${p.calledId !== null ? `. CALLED ON: ${p.calledId === p.byFactionId ? by : to} has been asked to come and has not yet` : ''}`
  })
}

/** What a faction has sworn, in words for the player who leads it. */
export async function pactsForLeader(db: Pick<Db, 'pact'>, factionId: string, turn: number): Promise<string[]> {
  const rows = await db.pact.findMany({
    where: { AND: [{ OR: [{ byFactionId: factionId }, { toFactionId: factionId }] }, { OR: [{ status: { in: ['STANDING', 'OFFERED'] } }, { status: 'BROKEN', turnSettled: { gte: turn - FAITHLESS_FOR } }] }] },
    include: PACT_WORDS, orderBy: [{ status: 'asc' }, { sinceTurn: 'desc' }, { id: 'asc' }], take: MOST_PACTS,
  })
  return rows.map((p) => {
    const mine = p.byFactionId === factionId
    const them = mine ? p.toFaction : p.byFaction
    const who = them.isDiscovered ? them.name : 'Somebody you do not know'
    if (p.status === 'OFFERED') {
      const offer = p.kind === 'GUARANTEE' ? (mine ? 'your protection' : 'its protection') : PACTS[p.kind].name
      return mine ? `You have offered ${who} ${offer}, and wait for an answer.` : `${who} offers you ${offer}. It is waiting for your answer.`
    }
    if (p.status === 'BROKEN') return p.brokenById === factionId ? `You broke your word to ${who}, and it has not been forgotten.` : `${who} broke its word to you.`
    const text = p.kind === 'TRUCE' ? `You have a truce with ${who}.`
      : p.kind === 'AID' ? `You and ${who} have sworn to come to each other’s defense.`
      : mine ? `You have sworn to defend ${who}.` : `${who} has sworn to defend you.`
    const called = p.calledId === null ? '' : p.calledId === factionId ? ' It is under attack and has called on you. Go to war beside it, or your word is broken.' : ' You have called on it, and wait to see whether it comes.'
    return text + called
  })
}

