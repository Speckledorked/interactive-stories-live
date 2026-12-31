// What may be said of somebody who died where no player was looking.

import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { mentionsName } from './tick/questTick'
import type { SimTurn } from './turnClock'

/** Deaths no player character has heard of. They stay off every page until one has. */
export const UNHEARD_DEATH = {
  type: 'npc.isAlive', newValue: 'deceased', witnesses: { none: { characterId: { not: null } } },
} satisfies Prisma.WorldEventWhereInput

/** The names in this campaign that nobody playing has come across yet. */
export async function unmetNames(campaignId: string): Promise<string[]> {
  const where = { campaignId, isDiscovered: false }
  const [factions, places] = await Promise.all([
    prisma.faction.findMany({ where, select: { name: true }, take: 500 }),
    prisma.location.findMany({ where, select: { name: true }, take: 1000 }),
  ])
  return [...factions, ...places].map((x) => x.name)
}

/** Pure: how somebody died, or nothing when saying so would name a secret. */
export function howTheyDied(reason: string, unmet: string[]): string {
  if (!reason || reason === 'Scene resolution' || unmet.some((name) => mentionsName(reason, name))) return ''
  return `${reason}.`
}

const SAID_DEAD = /\b(dead|died|death|killed|slain|murdered|body|corpse|buried|grave|funeral|mourn\w*)\b/i

/** Pure: is this person said to be dead here, by either name? */
export function saidToBeDead(text: string, name: string): boolean {
  const names = [name, ...name.split(/\s+/).filter((part) => /^\p{Lu}/u.test(part) && part.length > 2)]
  return text.split(/(?<=[.!?]["”]?)\s+/).some((sentence) => SAID_DEAD.test(sentence) && names.some((n) => mentionsName(sentence, n)))
}

/** Being told in a scene is hearing of it. Best effort. */
export async function hearOfDeaths(campaignId: string, turn: SimTurn, text: string, characterIds: string[]): Promise<void> {
  if (characterIds.length === 0 || !SAID_DEAD.test(text)) return
  try {
    const deaths = await prisma.worldEvent.findMany({
      where: { campaignId, type: 'npc.isAlive', newValue: 'deceased' },
      select: { id: true, targetName: true, witnesses: { where: { characterId: { in: characterIds } }, select: { characterId: true } } },
      orderBy: { turnNumber: 'desc' }, take: 100,
    })
    const data = deaths.filter((d) => saidToBeDead(text, d.targetName)).flatMap((d) =>
      characterIds.filter((id) => !d.witnesses.some((w) => w.characterId === id))
        .map((characterId) => ({ campaignId, worldEventId: d.id, characterId, grade: 'TOLD' as const, turnNumber: turn })))
    if (data.length > 0) await prisma.eventWitness.createMany({ data, skipDuplicates: true })
  } catch (error) {
    console.error('⚠️ Could not note who heard of a death (non-critical):', error)
  }
}
