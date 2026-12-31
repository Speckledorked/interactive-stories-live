// Who is dead, and which of the characters here have heard. The storyteller
// is told so that nobody walks into a scene after their own funeral, and so
// that a death far away is not known to people it has not reached.

import { prisma } from '@/lib/prisma'
import { howTheyDied, unmetNames } from '@/lib/game/deathNews'

/** The newest are the ones most likely to be written as if they were alive. */
const MOST_NAMED = 20

export async function theDead(campaignId: string, characters: Array<{ id: string; name: string }>): Promise<string[]> {
  const dead = await prisma.nPC.findMany({
    where: { campaignId, isAlive: false, isDiscovered: true }, select: { id: true, name: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: MOST_NAMED,
  })
  if (dead.length === 0) return []
  const deaths = await prisma.worldEvent.findMany({
    where: { campaignId, type: 'npc.isAlive', newValue: 'deceased', targetId: { in: dead.map((n) => n.id) } },
    select: { targetId: true, reason: true, witnesses: { where: { characterId: { in: characters.map((c) => c.id) } }, select: { characterId: true } } },
    orderBy: { turnNumber: 'desc' }, take: 100,
  })
  const unmet = await unmetNames(campaignId)
  return dead.map(({ id, name }) => {
    const death = deaths.find((d) => d.targetId === id)
    // From before such things were recorded, or nobody is here to ask about.
    if (!death || characters.length === 0) return `${name} is dead.`
    const heard = characters.filter((c) => death.witnesses.some((w) => w.characterId === c.id)).map((c) => c.name)
    const how = ` ${howTheyDied(death.reason, unmet)}`.trimEnd()
    if (heard.length === 0) return `${name} is dead, and NO PLAYER CHARACTER HERE HAS HEARD.${how}`
    return `${name} is dead.${how} Known to: ${heard.join(', ')}.`
  })
}
