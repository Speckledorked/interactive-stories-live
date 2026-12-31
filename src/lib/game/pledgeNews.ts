// What a character has heard that bears on a promise they made.
//
// A promise names the people, places, factions and quests it turns on, by id
// where the storyteller said so and otherwise in its wording. Any event about
// one of them counts, but only once it has reached that character
// (EventWitness) and only in the words a player may read.

import { prisma } from '@/lib/prisma'
import { buildWorldEventFog } from '@/lib/api/worldEventFog'
import { phraseWorldEvent } from './worldEventPhrasing'
import type { PledgeEndings } from './pledges'
import type { Pledge } from '@prisma/client'

export interface PledgeNewsItem {
  eventId: string
  /** SIMULATION turn it reached them. */
  heardTurn: number
  text: string
}
export type PledgeNews = ReadonlyMap<string, PledgeNewsItem[]>

type PledgeForNews = Pick<Pledge, 'id' | 'characterId' | 'status' | 'description' | 'toNpcId' | 'toFactionId' | 'needsNpcId' | 'aboutIds' | 'sinceTurn'>

const MAX_ITEMS = 4

/** The ordinary rise and fall of things, which settles no promise. */
const ROUTINE = [
  'faction.resources', 'faction.influence', 'faction.military', 'faction.threat', 'faction.debt', 'faction.beliefVector',
  'location_weather.weather', 'npc.currentPlan', 'npc.disposition', 'npc.importance',
  'character.favorRepaid', 'character.favorRefused', 'npc.favorCalled', 'faction.favorCalled',
  'character.promiseMade', 'character.promiseKept', 'character.promiseBroken', 'character.promiseFailed',
]

const TITLES = new Set(['the', 'old', 'lord', 'lady', 'sir', 'dame', 'king', 'queen', 'prince', 'princess', 'captain', 'commander', 'general', 'brother', 'sister', 'father', 'mother', 'doctor', 'master', 'mistress', 'house'])

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const says = (text: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu').test(text)

/**
 * Pure: which of these a promise's wording names. People are often called by
 * first name alone, which counts while only one person has it.
 */
export function namedIn(text: string, things: Array<{ ids: string[]; name: string; person?: boolean }>): string[] {
  const firstName = (name: string) => name.trim().split(/\s+/)[0].toLowerCase()
  const shared = new Map<string, number>()
  for (const t of things) if (t.person) shared.set(firstName(t.name), (shared.get(firstName(t.name)) ?? 0) + 1)
  return things.flatMap((t) => {
    if (t.name.trim().length < 3) return []
    if (says(text, t.name.trim())) return t.ids
    const first = firstName(t.name)
    return t.person && first.length >= 3 && !TITLES.has(first) && shared.get(first) === 1 && says(text, first) ? t.ids : []
  })
}

export async function loadPledgeNews(campaignId: string, pledges: PledgeForNews[]): Promise<PledgeNews> {
  const open = pledges.filter((p) => p.status === 'OPEN')
  if (open.length === 0) return new Map()

  const where = { campaignId }
  const select = { id: true, name: true } as const
  const [npcs, factions, locations, quests, wars, isVisible] = await Promise.all([
    prisma.nPC.findMany({ where, select }),
    prisma.faction.findMany({ where, select }),
    prisma.location.findMany({ where, select }),
    prisma.quest.findMany({ where, select }),
    prisma.war.findMany({ where, select: { id: true, name: true, attackerFactionId: true, defenderFactionId: true } }),
    buildWorldEventFog(campaignId, 'PLAYER'),
  ])
  const things = [
    ...npcs.map((n) => ({ ids: [n.id], name: n.name, person: true })),
    ...[...factions, ...locations, ...quests].map((t) => ({ ids: [t.id], name: t.name })),
    ...wars.map((w) => ({ ids: [w.id, w.attackerFactionId, w.defenderFactionId], name: w.name })),
  ]
  const concerns = new Map(open.map((p) => [p.id, new Set([
    ...p.aboutIds, p.toNpcId, p.toFactionId, p.needsNpcId, ...namedIn(p.description, things),
  ].filter((id): id is string => !!id))]))
  const ids = [...new Set([...concerns.values()].flatMap((set) => [...set]))]
  if (ids.length === 0) return new Map()

  const heard = await prisma.eventWitness.findMany({
    where: {
      campaignId,
      characterId: { in: [...new Set(open.map((p) => p.characterId))] },
      turnNumber: { gt: Math.min(...open.map((p) => p.sinceTurn)) },
      worldEvent: {
        significant: true,
        type: { notIn: ROUTINE },
        OR: [{ targetId: { in: ids } }, { relatedIds: { hasSome: ids } }],
      },
    },
    orderBy: [{ turnNumber: 'desc' }, { id: 'desc' }],
    take: 300,
    select: {
      characterId: true, turnNumber: true,
      worldEvent: { select: { id: true, type: true, targetType: true, targetId: true, targetName: true, previousValue: true, newValue: true, relatedIds: true } },
    },
  })

  const news = new Map<string, PledgeNewsItem[]>()
  for (const pledge of open) {
    const about = concerns.get(pledge.id)!
    const items: PledgeNewsItem[] = []
    for (const { characterId, turnNumber, worldEvent: event } of heard) {
      if (characterId !== pledge.characterId || turnNumber <= pledge.sinceTurn) continue
      if (!about.has(event.targetId) && !event.relatedIds.some((id) => about.has(id))) continue
      if (!isVisible(event)) continue
      const text = phraseWorldEvent(event)?.text
      if (!text || items.some((i) => i.text === text)) continue
      items.push({ eventId: event.id, heardTurn: turnNumber, text })
      if (items.length === MAX_ITEMS) break
    }
    if (items.length > 0) news.set(pledge.id, items.reverse())
  }
  return news
}

/** Which event each of a character's settled promises ended in. */
export async function loadPledgeEndings(campaignId: string, characterId: string): Promise<PledgeEndings> {
  const events = await prisma.worldEvent.findMany({
    where: { campaignId, targetId: characterId, type: { in: ['character.promiseKept', 'character.promiseBroken', 'character.promiseFailed'] } },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, previousValue: true },
  })
  // Of two worded alike, the newest wins.
  return new Map(events.reverse().map((e) => [e.previousValue ?? '', e.id]))
}
