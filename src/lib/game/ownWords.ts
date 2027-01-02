// What a player says of their own character: how they look, where they came
// from, what they want. Theirs to write, before the story starts and after.

import { prisma } from '@/lib/prisma'
import { WORD_LIMITS, type WordField } from './wordLimits'

/** Whether a scene has had them in it. From then on their past has been played on, and is only added to. */
export async function hasBeenInAScene(campaignId: string, characterId: string): Promise<boolean> {
  const [acted, scene] = await Promise.all([
    prisma.playerAction.findFirst({ where: { characterId }, select: { id: true } }),
    prisma.scene.findFirst({ where: { campaignId, participants: { path: ['characterIds'], array_contains: [characterId] } }, select: { id: true } }),
  ])
  return !!acted || !!scene
}

/** Pure: what is wrong with one of these as sent, in words for the player. Null when it can be kept. */
export function wordsProblem(field: WordField, sent: unknown, was: string | null, addOnly: boolean): string | null {
  if (sent !== null && typeof sent !== 'string') return 'That could not be read as text.'
  const text = sent ?? ''
  if (field === 'name' && !text.trim()) return 'A character needs a name.'
  // Something already longer may stay, and be cut down.
  if (text.length > WORD_LIMITS[field] && text.length > (was ?? '').length) return `That is too long. Keep it under ${WORD_LIMITS[field]} characters.`
  if (field === 'backstory' && addOnly && !text.startsWith((was ?? '').trim())) {
    return 'The story has already drawn on this past, so it can be added to but not rewritten.'
  }
  return null
}
