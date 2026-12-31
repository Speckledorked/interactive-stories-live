// Leading a faction from a distance. A player writes to their people in their
// own words; the letter takes as long as the road does, somebody opens it,
// does what they can of it and writes back.
//
// An order given in a scene needs none of this and takes effect at once
// (worldUpdaters/factionRule.ts). What was said in person since a letter was
// written stands over what the letter says.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { pactsForLeader } from './pacts'
import { RULE_FOR_PROMPT, courtForPrompt } from '@/lib/ai/factionRuleForPrompt'
import { readLetter } from '@/lib/ai/missiveReader'
import { tellOfAnswer, tellOfWar } from '@/lib/notifications/leader-notices'
import { seatOf } from './armies'
import { warRoom } from './command'
import { describeJourney } from './journeys'
import { CAMPS, LAWS, campOf, moodOf } from './laws'
import { RuleError, loyaltyOf } from './rule'
import { currentSimulationTurn } from './tick/simulationClock'
import type { WorldChange } from './tick/types'
import { persistWorldEvents } from './tick/worldEventLog'
import { simTurn, type SimTurn } from './turnClock'
import { distancesFrom, type AdjacencyEdge } from './worldGraph'
import { applyFactionRule, type Refusal } from './worldUpdaters/factionRule'

type Db = Prisma.TransactionClient

export const LONGEST_LETTER = 1200
/** Riders one faction can have looking for it at once. */
const MOST_ON_THE_ROAD = 3
/** A letter is never faster than this, nor slower. */
const SOONEST = 1
const LATEST = 5
/** The road between two places the map does not connect. */
const TRACKLESS = 3
const LETTERS_A_TURN = 3
/** Turns somebody keeps trying to make out a letter before giving up on it. */
const PATIENCE = 4
const MOST_NAMES = 60

/** Pure. How many turns a letter is on its way. */
export function turnsOnTheRoad(from: string | null, to: string | null, edges: AdjacencyEdge[]): number {
  const steps = !from || !to ? SOONEST : from === to ? 0 : distancesFrom(edges, from).get(to) ?? TRACKLESS
  return Math.min(LATEST, Math.max(SOONEST, Math.ceil(steps)))
}

/** Where a faction's people would be found, with its leader away. */
async function whereTheyAre(db: Db, campaignId: string, factionId: string, leaderAt: string | null): Promise<string | null> {
  const places = await db.location.findMany({ where: { campaignId, ownerFactionId: factionId }, select: { id: true, ownerFactionId: true, population: true } })
  const held = seatOf(factionId, places, places.some((p) => p.id === leaderAt) ? leaderAt : null)
  if (held) return held
  return (await db.nPC.findFirst({
    where: { factionId, isAlive: true, locationId: { not: null } }, orderBy: [{ importance: 'desc' }, { id: 'asc' }], select: { locationId: true },
  }))?.locationId ?? null
}

/** Send one. Throws RuleError when it cannot be sent. */
export async function sendLetter(character: { id: string; campaignId: string; locationId: string | null }, factionId: string, text: string): Promise<void> {
  const { campaignId } = character
  const turn = simTurn(await currentSimulationTurn(campaignId))
  await prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM "Faction" WHERE id = ${factionId} FOR NO KEY UPDATE`
    const f = await db.faction.findFirst({ where: { id: factionId, campaignId, isActive: true, leaderCharacterId: character.id }, select: { name: true } })
    if (!f) throw new RuleError('That faction no longer answers to you')
    if (await db.factionMissive.count({ where: { factionId, turnRead: null } }) >= MOST_ON_THE_ROAD) {
      throw new RuleError(`You have as many letters on the road to ${f.name} as you have riders. Wait for one to arrive`)
    }
    const [to, edges] = await Promise.all([
      whereTheyAre(db, campaignId, factionId, character.locationId),
      db.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    ])
    await db.factionMissive.create({
      data: { campaignId, factionId, characterId: character.id, text, turnSent: turn, turnDue: turn + turnsOnTheRoad(character.locationId, to, edges) },
    })
  })
}

/** Open whatever has arrived. Best effort: one that could not be read waits a turn. */
export async function openLetters(campaignId: string, turn: SimTurn): Promise<void> {
  const due = await prisma.factionMissive.findMany({
    where: { campaignId, turnRead: null, turnDue: { lte: turn } }, orderBy: [{ createdAt: 'asc' }], take: LETTERS_A_TURN, select: { id: true },
  }).catch((error) => { console.error('  ⚠️ Could not look for letters:', error); return [] })
  // One at a time: a second letter is read by people who have acted on the first.
  for (const { id } of due) {
    try {
      await open(id, turn)
    } catch (error) {
      console.error('  ⚠️ Could not open a letter (it waits a turn):', error)
    }
  }
}

async function open(id: string, turn: SimTurn): Promise<void> {
  const letter = await prisma.factionMissive.findUniqueOrThrow({
    where: { id },
    include: {
      character: { select: { id: true, name: true, isAlive: true } },
      faction: { include: {
        ...RULE_FOR_PROMPT,
        members: { where: { isAlive: true }, orderBy: [{ importance: 'desc' as const }, { id: 'asc' as const }], take: 8 },
      } },
    },
  })
  const { faction: f, campaignId, characterId } = letter
  if (f.leaderCharacterId !== characterId || !f.isActive) {
    const answer = f.isActive ? `It was opened, but ${f.name} no longer answers to you, and nothing came of it.` : `There was nobody left in ${f.name} to open it.`
    const { count } = await prisma.factionMissive.updateMany({ where: { id, turnRead: null }, data: { turnRead: turn, answer } })
    if (count > 0) await tellOfAnswer(letter, { faction: f.name, by: null, answer })
    return
  }

  const [factions, places, war, pacts, since] = await Promise.all([
    prisma.faction.findMany({ where: { campaignId, isActive: true }, orderBy: [{ threatLevel: 'desc' }, { id: 'asc' }] }),
    prisma.location.findMany({ where: { campaignId, world: null, isDiscovered: true }, select: { name: true }, orderBy: { name: 'asc' }, take: MOST_NAMES }),
    warRoom(prisma, f.id),
    pactsForLeader(prisma, f.id, turn),
    prisma.worldEvent.findMany({
      where: { campaignId, targetId: f.id, origin: 'sceneResolution', significant: true, createdAt: { gt: letter.createdAt } }, orderBy: { createdAt: 'asc' }, take: 8, select: { reason: true },
    }),
  ])
  const { matter = null, cannot = [] } = courtForPrompt(f, turn)
  const read = await readLetter(campaignId, {
    faction: f.name, leader: letter.character.name, text: letter.text, laws: f.laws.map((l) => LAWS[l.kind].label),
    matter,
    war: war ? `${war.name}, against ${war.against.join(' and ')}. ${war.standing}${war.offer === 'THEIRS' ? ' They are offering peace.' : ''}` : null,
    pacts, cannot, since: since.flatMap((e) => e.reason ?? []),
    people: f.members.map((m) => ({ name: m.name, about: `${moodOf(loyaltyOf(m)).toLowerCase()}, wants ${CAMPS[campOf(m)].wants}${m.voice ? `. Speaks like this: ${m.voice}` : ''}` })),
    places: places.map((p) => p.name),
    factions: factions.filter((o) => o.isDiscovered && o.id !== f.id).slice(0, MOST_NAMES).map((o) => o.name),
  })
  if (!read) {
    if (turn - letter.turnDue < PATIENCE) return
    const answer = 'It arrived too badly spoiled by the road to read, and nothing came of it.'
    const { count } = await prisma.factionMissive.updateMany({ where: { id, turnRead: null }, data: { turnRead: turn, answer } })
    if (count > 0) await tellOfAnswer(letter, { faction: f.name, by: null, answer })
    return
  }

  const refused: Refusal[] = []
  const done = await prisma.$transaction(async (db) => {
    // Called back in a scene, or lost its leader, while it was being read.
    const { count } = await db.factionMissive.updateMany({
      where: { id, turnRead: null, faction: { leaderCharacterId: characterId } }, data: { turnRead: turn, answeredBy: read.reader },
    })
    if (count === 0) return null
    const { goal, current_plan, ...rule } = read.orders
    if (goal || current_plan) {
      await db.faction.update({ where: { id: f.id }, data: { ...(goal ? { goal } : {}), ...(current_plan ? { currentPlan: current_plan } : {}) } })
    }
    const changes = await applyFactionRule(db, campaignId, [{ faction_name_or_id: f.id, changes: rule }], factions, turn, [characterId], refused)
    const answer = [read.answer, ...refused.map((r) => `One thing could not be done. ${r.why}.`)].join('\n\n')
    await db.factionMissive.update({ where: { id }, data: { answer } })
    // Not 'sceneResolution': a later letter is not bound by this one (`since`).
    return { changes: changes.map((c): WorldChange => ({ ...c, origin: 'consequence' })), answer }
  })
  if (!done) return

  const { events } = await persistWorldEvents(campaignId, turn, done.changes)
  await prisma.eventWitness.createMany({
    data: events.filter((e) => e.significant).map((e) => ({
      campaignId, worldEventId: e.id, characterId, grade: 'TOLD' as const, turnNumber: turn,
    })),
    skipDuplicates: true,
  })
  await tellOfWar(campaignId, done.changes, characterId)
  await tellOfAnswer(letter, { faction: f.name, by: read.reader, answer: done.answer })
}

/** Pure. The letters a leader has sent, as they would remember them. */
export function writeLetters(letters: Array<{ text: string; turnDue: number; turnRead: number | null; answeredBy: string | null; answer: string | null }>, turn: number, hoursPerTurn: number): string[] {
  return letters.flatMap((l) => {
    const wrote = `"${l.text}"`
    if (l.turnRead === null) {
      const left = l.turnDue - turn
      return [left > 0
        ? `Your letter is on the road and should reach them in ${describeJourney(left * hoursPerTurn)}: ${wrote}`
        : `Your letter should be in their hands any time now: ${wrote}`]
    }
    return [`You wrote: ${wrote}`, l.answeredBy ? `${l.answeredBy} wrote back: "${l.answer}"` : l.answer ?? '']
  })
}
