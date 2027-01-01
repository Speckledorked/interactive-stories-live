// An origin card is for one character.
//
// Every player in a campaign picks from the same few, so two who picked the
// same one were the same person under two names. Taking a card puts it away
// (takenAt) and has another written for its place (replacedAt). The row stays:
// a new card must not repeat an old one.

import { prisma } from '@/lib/prisma'
import { writeOriginCard } from '@/lib/ai/originCard'
import { buildLoreDigest } from '@/lib/lore/loreDigest'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { parseAdvancementTrack } from './advancementTrack'
import type { GeneratedStatLabels } from '@/lib/ai/worldGenerator'

const DIGEST_CHARS = 12_000
/** Long enough that whoever took the card has had theirs asked for. */
const OVERDUE_MS = 2 * 60_000

/** Somebody else got there first. The player can choose another. */
export class CardTakenError extends Error {}

/** Put a card away for one character. False when there is no such card any more. */
export async function takeCard(campaignId: string, cardId: string): Promise<boolean> {
  const { count } = await prisma.campaignArchetype.updateMany({ where: { id: cardId, campaignId, takenAt: null }, data: { takenAt: new Date() } })
  if (count > 0) return true
  const card = await prisma.campaignArchetype.findFirst({ where: { id: cardId, campaignId }, select: { name: true } })
  if (card) throw new CardTakenError(`Somebody has already begun as ${card.name}. Choose another.`)
  return false
}

/** The character was not made after all. */
export const giveBackCard = (cardId: string) =>
  prisma.campaignArchetype.updateMany({ where: { id: cardId, replacedAt: null }, data: { takenAt: null } })

export const askForNewCard = (cardId: string) =>
  kickInternalWorker('/api/internal/write-card', { cardId }, () => replaceCard(cardId))

/** Longer than one takes to write. Past this the writing died. */
const WRITING_MS = 60_000

/** How many taken cards are still waiting for the one that takes their place. */
export function cardsComing(cards: { takenAt: Date | null; replacedAt: Date | null; createdAt: Date }[], now = Date.now()): number {
  const notBegun = cards.filter((c) => c.takenAt && !c.replacedAt).length
  const begun = cards.flatMap((c) => (c.replacedAt && now - c.replacedAt.getTime() < WRITING_MS ? [c.replacedAt.getTime()] : []))
  const since = Math.min(...begun)
  const arrived = cards.filter((c) => c.createdAt.getTime() >= since).length
  return notBegun + Math.max(0, begun.length - arrived)
}

/** Ask again for any that should have come by now, such as when the credit had run out. */
export async function askForOverdueCards(campaignId: string): Promise<void> {
  const overdue = await prisma.campaignArchetype.findMany({
    where: { campaignId, replacedAt: null, takenAt: { lt: new Date(Date.now() - OVERDUE_MS) } },
    select: { id: true }, take: 4,
  })
  await Promise.all(overdue.map(({ id }) => askForNewCard(id)))
}

/** Write the card that takes a taken one's place. Claims it first, so any number of asks write one. Never throws. */
export async function replaceCard(cardId: string): Promise<boolean> {
  const { count } = await prisma.campaignArchetype.updateMany({
    where: { id: cardId, takenAt: { not: null }, replacedAt: null }, data: { replacedAt: new Date() },
  })
  if (count === 0) return false
  try {
    const { campaignId, originFamiliarity } = await prisma.campaignArchetype.findUniqueOrThrow({ where: { id: cardId }, select: { campaignId: true, originFamiliarity: true } })
    const [campaign, factions, capabilities, cards, lore] = await Promise.all([
      prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { title: true, description: true, universe: true, statLabels: true, advancementTrack: true } }),
      prisma.faction.findMany({ where: { campaignId, isActive: true, isDiscovered: true }, select: { name: true } }),
      prisma.campaignCapability.findMany({ where: { campaignId, isSecret: false, isShadow: false }, select: { key: true, domain: true, tier: true } }),
      prisma.campaignArchetype.findMany({ where: { campaignId }, select: { name: true, description: true }, orderBy: { createdAt: 'desc' }, take: 30 }),
      buildLoreDigest(prisma, campaignId, { maxChars: DIGEST_CHARS }),
    ])
    const card = await writeOriginCard({
      campaignId, title: campaign.title, description: campaign.description ?? '', universe: campaign.universe || 'Original',
      statLabels: (campaign.statLabels as unknown as GeneratedStatLabels | null) ?? undefined,
      track: parseAdvancementTrack(campaign.advancementTrack),
      factions: factions.map((f) => f.name), capabilities, written: cards, origin: originFamiliarity, lore: lore?.digest,
    })
    if (!card) throw new Error('Nothing usable came back')
    await prisma.campaignArchetype.create({
      data: {
        campaignId, name: card.name, description: card.description, originFamiliarity: card.originFamiliarity,
        suggestedStats: (card.suggestedStats as object | null) || undefined,
        startingGear: (card.startingGear as object | null) || undefined,
        startingTie: (card.startingTie as object | null) || undefined,
        backstoryPrompts: card.backstoryPrompts, glimpseCapabilityKeys: card.glimpseCapabilityKeys,
        startingTier: card.startingTier, startingCapabilityKeys: card.startingCapabilityKeys,
      },
    })
    return true
  } catch (error) {
    console.error(`No new origin card in place of ${cardId}:`, error)
    await prisma.campaignArchetype.updateMany({ where: { id: cardId }, data: { replacedAt: null } }).catch(console.error)
    return false
  }
}
