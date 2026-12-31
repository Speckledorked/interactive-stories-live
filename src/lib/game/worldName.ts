// The name of the world a story is set in, worked out once and kept.

import { prisma } from '@/lib/prisma'
import { askWorldName } from '@/lib/ai/worldName'

const LORE = { pages: 2, chars: 1500 }

/** '' when it has none, null when that could not be worked out just now. */
export async function nameTheWorld(campaignId: string): Promise<string | null> {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { worldName: true, title: true, universe: true, description: true } })
  if (!campaign) return null
  if (campaign.worldName !== null) return campaign.worldName
  const [places, lore] = await Promise.all([
    prisma.location.findMany({ where: { campaignId, world: null }, select: { name: true }, orderBy: { createdAt: 'asc' }, take: 12 }),
    prisma.loreEntry.findMany({
      where: { campaignId, tags: { hasEvery: ['world', 'lead'] } }, select: { content: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: LORE.pages,
    }),
  ])
  const worldName = await askWorldName({
    title: campaign.title, universe: campaign.universe || 'Original', description: campaign.description ?? '',
    places: places.map((p) => p.name), lore: lore.map((l) => l.content.slice(0, LORE.chars)).join('\n\n'),
  })
  if (worldName !== null) await prisma.campaign.update({ where: { id: campaignId }, data: { worldName } })
  return worldName
}
