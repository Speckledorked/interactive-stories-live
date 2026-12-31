import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/ai/loreRetrieval', () => ({ retrieveRelevantLore: vi.fn() }))
import { assemble, isIn } from '../canonPages'
import { ATTRIBUTE_PAGE, POWER_PAGE, rankPages } from '../essentials'

it('knows a page about attributes or powers by its title', () => {
  for (const t of ['Attributes', 'Stats', 'Ability Scores', 'Primary attributes', 'Attributes (System)']) expect(ATTRIBUTE_PAGE.test(t), t).toBe(true)
  for (const t of ['Statistical analysis', 'Status quo', 'Statue of Mercy']) expect(ATTRIBUTE_PAGE.test(t), t).toBe(false)
  for (const t of ['Essences', 'Magic', 'Magic System', 'Awakening Stones', 'Ranks', 'Racial Abilities']) expect(POWER_PAGE.test(t), t).toBe(true)
  for (const t of ['Blood (Essence)', 'Magic Society', 'Awakening Stone of Karma']) expect(POWER_PAGE.test(t), t).toBe(false)
})

it('brings a short page on attributes in ahead of long ones nobody filed', () => {
  const page = (title: string, length: number) => ({ title, length }) as any
  const pages = [...Array.from({ length: 50 }, (_, i) => page(`Fight ${i}`, 90_000)), page('Attributes', 900)]
  expect(rankPages(pages, {}, new Map(), new Set(), 10).order[0]).toBe('Attributes')
})

describe('assemble', () => {
  it('puts parts back in order, takes each once, and keeps to the room there is', () => {
    const entry = (title: string, content: string) => ({ title, content })
    const pages = assemble([entry('E (part 2)', 'b'), entry('E (part 10)', 'c'), entry('E (part 1)', 'a'), entry('E (part 1)', 'a'), entry('F', 'x'.repeat(50))], 20, 25)
    expect(pages[0]).toEqual({ title: 'E', text: 'a\n\nb\n\nc' })
    expect(pages[1].text).toHaveLength(18)
  })
})

it('finds whole names only', () => {
  expect(isIn("Adventurer's Tools", 'the Adventurer’s Tools (Magic)')).toBe(true)
  expect(isIn('Speed', 'a speedy one')).toBe(false)
  expect(isIn('!!', 'anything')).toBe(false)
})
