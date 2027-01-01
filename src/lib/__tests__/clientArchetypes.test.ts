import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/clientAuth', () => ({ authenticatedFetch: vi.fn() }))

import { authenticatedFetch } from '@/lib/clientAuth'
import { addCards, waitForCards } from '../clientArchetypes'

const card = (id: string) => ({ id, name: id }) as any
const answer = (coming: number, ...ids: string[]) => ({ ok: true, json: async () => ({ archetypes: ids.map(card), coming }) })
const fetched = authenticatedFetch as any

describe('waiting for a new origin card', () => {
  beforeEach(() => { vi.useFakeTimers(); fetched.mockReset() })
  afterEach(() => vi.useRealTimers())

  it('looks until it is in, and no longer', async () => {
    fetched.mockResolvedValueOnce(answer(1, 'a')).mockResolvedValueOnce(answer(0, 'a', 'b'))
    const seen: unknown[] = []
    waitForCards('c', 1, (cards, more) => seen.push([cards.map((c) => c.id), more]))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toEqual([[['a'], true], [['a', 'b'], false]])
    expect(fetched).toHaveBeenCalledWith('/api/campaigns/c/archetypes?waiting=1')
  })

  it('gives up on one that never comes, and says so even when the last look failed', async () => {
    fetched.mockResolvedValue(answer(1, 'a'))
    const more: boolean[] = []
    waitForCards('c', 1, (_, m) => more.push(m))
    await vi.advanceTimersByTimeAsync(33_000)
    fetched.mockResolvedValue({ ok: false })
    await vi.advanceTimersByTimeAsync(300_000)
    expect(fetched).toHaveBeenCalledTimes(12)
    expect(more.at(-1)).toBe(false)
  })

  it('stops saying one is coming when it could not look at all', async () => {
    fetched.mockRejectedValue(new Error('offline'))
    const more: boolean[] = []
    waitForCards('c', 1, (_, m) => more.push(m))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(more.at(-1)).toBe(false)
  })

  it('does not look when none is coming, or once stopped', async () => {
    waitForCards('c', 0, vi.fn())
    waitForCards('c', 1, vi.fn())()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetched).not.toHaveBeenCalled()
  })

  it('leaves the cards already shown where they are', () => {
    const shown = [card('a'), card('b')]
    expect(addCards(shown, [card('b'), card('c')]).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(addCards(shown, [card('b')])).toBe(shown)
  })
})
