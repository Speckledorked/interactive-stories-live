// The pages of a world's lore that say what people are made of (attributes)
// and what they can learn (powers). Found by title first: a wiki's page
// called "Attributes" is short, and a search by meaning loses it among
// hundreds of others that only use the word.

import { prisma } from '@/lib/prisma'
import { retrieveRelevantLore } from '@/lib/ai/loreRetrieval'
import { ATTRIBUTE_PAGE, POWER_PAGE } from './essentials'

export interface CanonPage { title: string; text: string }

const PART = / \(part (\d+)\)$/
const bare = (title: string) => title.replace(PART, '').trim()
const part = (title: string) => Number(PART.exec(title)?.[1] ?? 1)

/** Pure: pages put back together from their parts, each cut to size, until the room runs out. */
export function assemble(entries: Array<{ title: string; content: string }>, perPage: number, room: number): CanonPage[] {
  const pages = new Map<string, Array<{ title: string; content: string }>>()
  for (const e of entries) {
    const parts = pages.get(bare(e.title)) ?? []
    // The same wiki read twice holds the same page twice.
    if (!parts.some((p) => p.title === e.title)) pages.set(bare(e.title), [...parts, e])
  }
  const out: CanonPage[] = []
  for (const [title, parts] of pages) {
    if (room <= 0) break
    const text = parts.sort((a, b) => part(a.title) - part(b.title)).map((p) => p.content).join('\n\n').slice(0, Math.min(perPage, room))
    out.push({ title, text })
    room -= text.length
  }
  return out
}

async function find(campaignId: string, wanted: RegExp, queries: string[], each: number, perPage: number, room: number): Promise<CanonPage[]> {
  const titles = await prisma.loreEntry.findMany({ where: { campaignId }, select: { id: true, title: true }, orderBy: { id: 'asc' } })
  if (titles.length === 0) return []
  const named = titles.filter((t) => wanted.test(bare(t.title))).slice(0, 60)
  const [byTitle, ...byMeaning] = await Promise.all([
    prisma.loreEntry.findMany({ where: { id: { in: named.map((t) => t.id) } }, select: { title: true, content: true }, orderBy: { id: 'asc' } }),
    ...queries.map((q) => retrieveRelevantLore(campaignId, q, { maxEntries: each, minSimilarity: 0.3 })),
  ])
  return assemble([...byTitle, ...byMeaning.flat()], perPage, room)
}

export const attributePages = (campaignId: string) =>
  find(campaignId, ATTRIBUTE_PAGE, ['the attributes or stats every character has, and what each one measures'], 3, 6_000, 14_000)

export const powerPages = (campaignId: string) =>
  find(campaignId, POWER_PAGE, [
    'how people here gain powers and what kinds of power there are',
    'an ability, spell or technique a person can use, with its cost and effect',
    'fighting styles, crafts and professions people train in',
  ], 14, 3_500, 42_000)

const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `

/** Is this name really in the text? Whole words, any case or punctuation. */
export const isIn = (name: string, text: string): boolean => plain(name).trim() !== '' && plain(text).includes(plain(name))
