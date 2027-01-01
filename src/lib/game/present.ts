// Whose player is still in the campaign. Leaving, being removed and being
// banned all leave the character behind, alive and out of play, so who is
// "here" is read from the membership and never stored a second time.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

const MOST_NAMED = 6

/** Spread into a character query to keep only those with somebody to play them. */
export function played(campaignId: string) {
  return { user: { campaignMemberships: { some: { campaignId } } } } satisfies Prisma.CharacterWhereInput
}

/** For the storyteller: living player characters whose player has left. */
export async function theDeparted(campaignId: string): Promise<string[]> {
  const gone = await prisma.character.findMany({
    where: { campaignId, isAlive: true, user: { campaignMemberships: { none: { campaignId } } } },
    select: { name: true }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: MOST_NAMED,
  })
  return gone.map((c) => c.name)
}

export const DEPARTED_RULE =
  'They are alive and off living their own lives, so never write them as present, speaking or acting. If the story has not yet said why they are gone, let somebody give a small, ordinary reason that suits them, once, and move on. Never kill, hurt or disgrace them, or settle anything for them: they may come back.'
