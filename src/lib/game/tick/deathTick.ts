// src/lib/game/tick/deathTick.ts
//
// People the player has met can die where nobody is watching. Rarely, never
// more than one at a time, and only of something that happened: a battle, a
// fight over who leads, a faction falling apart, a town coming down.
//
// It works from what the turn before left on record, so a death always has
// the event that caused it to point back to. Everything that follows is
// somebody else's job, and runs after this: who leads next, who mourns,
// which promises can no longer be kept, whose errand it was.
//
// Nobody in the story being told right now dies here. Somebody who only
// matters to a player from further back can, at half the odds.

// roster-exempt: this asks who was caught up in one event, not who is being
// simulated this turn.

import { TickContext, TickHandlerResult, WorldChange, stableHash } from './types'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { campOf } from '../laws'
import { feelsStrongly, regardMap } from '../regard'
import { applyGrudges, friendsOf } from '../grudges'
import { mentionsName } from './questTick'

/** Turns the world goes without losing anybody after somebody dies. */
export const RESPITE = 10
/** Nobody has given the world a reason to notice whether these live. */
const NOTABLE = 2
/** Scenes back that still count as the story being told now. */
const RECENT_SCENES = 3
/** Below this a place is in ruins (locationConditionTick's RUINED). */
const RUINED_BELOW = 25

export const DEATH_PCT = { BATTLE_LOST: 12, BATTLE_WON: 4, OUSTED: 30, FAILED_COUP: 25, COLLAPSE: 25, RUIN: 8 } as const

export interface Mortal {
  id: string
  name: string
  importance: number
  factionId: string | null
  factionRole: string | null
  locationId: string | null
  description: string | null
  goals: string | null
}

export interface Peril {
  id: string
  type: string
  targetId: string
  targetName: string
  previousValue: string | null
  newValue: string | null
  relatedIds: string[]
  locationId: string | null
}

export interface Danger {
  pct: number
  who: Mortal[]
  reason: (name: string) => string
  /** The faction that did it, when one did. */
  by?: string
  coup?: boolean
}

/** Pure: who this event could have killed, and how likely. */
export function dangersOf(event: Peril, people: Mortal[], events: Peril[], names: ReadonlyMap<string, string>): Danger[] {
  const only = (ids: string[]) => people.filter((p) => ids.includes(p.id))
  switch (event.type) {
    case 'faction.battle': {
      const [loser] = event.relatedIds
      const place = event.locationId && names.get(event.locationId)
      const where = place ? ` at ${place}` : ''
      const lost = names.get(loser) ?? 'their enemies'
      const fought = (factionId: string) =>
        people.filter((p) => p.factionId === factionId && (p.locationId === event.locationId || campOf(p) === 'SWORDS'))
      return [
        { pct: DEATH_PCT.BATTLE_LOST, who: fought(loser), by: event.targetId, reason: (n) => `${n} was killed when ${event.targetName} beat ${lost}${where}` },
        { pct: DEATH_PCT.BATTLE_WON, who: fought(event.targetId), by: loser, reason: (n) => `${n} was killed fighting ${lost}${where}, though ${event.targetName} won the day` },
      ]
    }
    case 'faction.challengeSettled': {
      if (event.newValue === 'HELD') {
        return [{ pct: DEATH_PCT.FAILED_COUP, who: only(event.relatedIds.slice(0, 1)), coup: true, reason: (n) => `${n} was killed after trying and failing to take over ${event.targetName}` }]
      }
      if (event.newValue !== 'OUSTED') return []
      const handover = events.find((e) => e.type === 'npc.factionRole' && e.newValue === 'LEADER' && e.relatedIds[0] === event.targetId)
      return [{ pct: DEATH_PCT.OUSTED, who: only(handover?.relatedIds.slice(1) ?? []), coup: true, reason: (n) => `${n} was killed when ${event.targetName} was taken from them` }]
    }
    case 'faction.collapsed':
      return [{ pct: DEATH_PCT.COLLAPSE, who: only(event.relatedIds), reason: (n) => `${n} did not outlive the fall of ${event.targetName}` }]
    case 'location_condition.conditionScore':
      if (!(Number(event.previousValue) >= RUINED_BELOW && Number(event.newValue) < RUINED_BELOW)) return []
      return [{ pct: DEATH_PCT.RUIN, who: people.filter((p) => p.locationId === event.targetId), reason: (n) => `${n} died as ${event.targetName} fell into ruin` }]
    default:
      return []
  }
}

/** Pure: whom, of those in danger, it takes. */
export function whoDies(danger: Danger, eventId: string, close: ReadonlySet<string>): Mortal | null {
  const roll = (id: string, what: string) => stableHash(`${eventId}:${id}:${what}`)
  const [unlucky] = [...danger.who].sort((a, b) => roll(a.id, 'draw') - roll(b.id, 'draw') || (a.id < b.id ? -1 : 1))
  if (!unlucky) return null
  return roll(unlucky.id, 'dies') % 100 < danger.pct / (close.has(unlucky.id) ? 2 : 1) ? unlucky : null
}

const PERILS = ['faction.battle', 'faction.challengeSettled', 'faction.collapsed', 'location_condition.conditionScore']

export async function tickDeaths(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber } = ctx
  const rows = await db.worldEvent.findMany({
    where: { campaignId, turnNumber: turnNumber - 1, type: { in: [...PERILS, 'npc.factionRole'] } },
    select: { id: true, type: true, targetId: true, targetName: true, previousValue: true, newValue: true, relatedIds: true, originLocationId: true },
    orderBy: { id: 'asc' },
  })
  const events: Peril[] = rows.map(({ originLocationId, ...row }) => ({ ...row, locationId: originLocationId }))
  if (!events.some((e) => PERILS.includes(e.type))) return { changes: [] }
  const lately = await db.worldEvent.findFirst({
    where: { campaignId, type: 'npc.isAlive', newValue: 'deceased', turnNumber: { gt: turnNumber - RESPITE } }, select: { id: true },
  })
  if (lately) return { changes: [] }

  const people = await db.nPC.findMany({
    where: { campaignId, isAlive: true, importance: { gte: NOTABLE } },
    select: { id: true, name: true, importance: true, factionId: true, factionRole: true, locationId: true, description: true, goals: true },
    orderBy: { id: 'asc' },
  })
  if (people.length === 0) return { changes: [] }
  const { safe, close } = await whoIsInTheStory(ctx, people)
  const mortal = people.filter((p) => !safe.has(p.id))

  const nameIds = events.flatMap((e) => [e.targetId, ...e.relatedIds, ...(e.locationId ? [e.locationId] : [])])
  const [factions, places] = await Promise.all([
    db.faction.findMany({ where: { campaignId, id: { in: nameIds } }, select: { id: true, name: true } }),
    db.location.findMany({ where: { campaignId, id: { in: nameIds } }, select: { id: true, name: true } }),
  ])
  const names = new Map([...factions, ...places].map((x) => [x.id, x.name]))

  for (const event of events) {
    for (const danger of dangersOf(event, mortal, events, names)) {
      const dead = whoDies(danger, event.id, close)
      if (dead) return { changes: [await kill(ctx, dead, danger, event)] }
    }
  }
  return { changes: [] }
}

async function kill(ctx: TickContext, dead: Mortal, danger: Danger, event: Peril): Promise<WorldChange> {
  const { db, campaignId } = ctx
  // Whoever leads the side that did it answers for it.
  const by = danger.by ? await db.faction.findUnique({
    where: { id: danger.by }, select: { name: true, leaderCharacter: { select: { id: true, name: true, relationships: true } } },
  }) : null
  const blamed = by?.leaderCharacter ?? null
  if (!ctx.dryRun) {
    await db.nPC.update({ where: { id: dead.id }, data: { isAlive: false, harm: 6 } })
    if (blamed) await applyGrudges(db, campaignId, dead, blamed, `Led ${by!.name} when it killed their friend ${dead.name}`, 0.5)
    // Whoever has the seat now is not somebody a friend of theirs will serve gladly.
    if (danger.coup) {
      for (const friend of await friendsOf(db, campaignId, dead.id)) {
        const held = parseDisposition(friend.disposition) ?? NEUTRAL_DISPOSITION
        await db.nPC.update({ where: { id: friend.id }, data: { disposition: { ...held, loyalty: Math.max(0, held.loyalty - 25) } } })
      }
    }
  }
  return {
    entityType: 'NPC', entityId: dead.id, entityName: dead.name, campaignId, field: 'isAlive',
    previousValue: 'alive', newValue: 'deceased', reason: danger.reason(dead.name),
    significant: true, importance: 'MAJOR', originLocationId: event.locationId ?? dead.locationId,
    relatedIds: [dead.factionId, blamed?.id].filter((id): id is string => Boolean(id)),
    causes: [{ eventId: event.id }],
  }
}

/** Who cannot die offscreen, and who is less likely to. */
async function whoIsInTheStory(ctx: TickContext, people: Mortal[]): Promise<{ safe: Set<string>; close: Set<string> }> {
  const { db, campaignId } = ctx
  const told = { sceneIntroText: true, sceneResolutionText: true } as const
  const [open, recent, players, pledges, theirs, quests] = await Promise.all([
    db.scene.findMany({ where: { campaignId, status: { not: 'RESOLVED' } }, select: told, take: 20 }),
    db.scene.findMany({ where: { campaignId }, orderBy: { sceneNumber: 'desc' }, take: RECENT_SCENES, select: told }),
    db.character.findMany({ where: { campaignId, isAlive: true }, select: { locationId: true, relationships: true } }),
    db.pledge.findMany({ where: { campaignId, status: 'OPEN' }, select: { toNpcId: true, needsNpcId: true } }),
    db.npcPledge.findMany({ where: { campaignId, status: 'OPEN' }, select: { npcId: true } }),
    db.quest.findMany({ where: { campaignId, status: 'ACTIVE' }, select: { givenByNpcId: true } }),
  ])
  const text = [...open, ...recent].map((s) => `${s.sceneIntroText ?? ''}\n${s.sceneResolutionText ?? ''}`).join('\n')
  const here = new Set(players.map((p) => p.locationId).filter(Boolean))
  const close = new Set([
    ...players.flatMap((p) => Object.entries(regardMap(p.relationships)).filter(([, entry]) => feelsStrongly(entry)).map(([id]) => id)),
    ...pledges.flatMap((p) => [p.toNpcId, p.needsNpcId]),
    ...theirs.map((p) => p.npcId),
    ...quests.map((q) => q.givenByNpcId),
  ].filter((id): id is string => Boolean(id)))
  const safe = new Set(people.filter((p) => (p.locationId && here.has(p.locationId)) || inText(text, p.name)).map((p) => p.id))
  return { safe, close }
}

/** Scenes call people by a first name or a surname as often as by both. */
function inText(text: string, name: string): boolean {
  return mentionsName(text, name) || name.split(/\s+/).some((part) => /^\p{Lu}/u.test(part) && part.length > 2 && mentionsName(text, part))
}
