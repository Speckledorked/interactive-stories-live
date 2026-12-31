import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../mediaWikiClient', () => ({
  fetchMostLinked: vi.fn(), fetchFrontPageLinks: vi.fn(), listCategories: vi.fn(), listPagesInCategories: vi.fn(),
}))
import { fetchFrontPageLinks, fetchMostLinked, listCategories, listPagesInCategories } from '../mediaWikiClient'
import { categoryKind, pickCategories, planEssentials, rankPages } from '../essentials'

describe('categoryKind', () => {
  it.each([
    ['Locations', 'place'], ['Cities in the North', 'place'], ['Great Houses', 'faction'], ['Characters by location', 'person'],
    ['Magic', 'rule'], ['Battles', 'history'], ['Location images', null], ['Stubs', null], ['Free_Cities', 'place'],
  ])('%s holds %s', (title, kind) => expect(categoryKind(title)).toBe(kind))
})

describe('pickCategories', () => {
  it('takes the plain one before a bigger, narrower one', () => {
    const all = [{ title: 'Ruined castles', pageCount: 900 }, { title: 'Locations', pageCount: 12 }, { title: 'Empty towns', pageCount: 0 }, { title: 'Magic', pageCount: 5 }]
    expect(pickCategories(all, 'place')).toEqual(['Locations', 'Ruined castles'])
  })
})

const page = (title: string, length = 100) => ({ title, length })

describe('rankPages', () => {
  const places = Array.from({ length: 30 }, (_, i) => `Town ${i}`)
  const people = Array.from({ length: 30 }, (_, i) => `Person ${i}`)
  const pages = [page('Geography', 10), page('Chapter 9', 99999), ...places.map((t) => page(t)), ...people.map((t) => page(t, 9000))]
  const filed = { place: new Set(places), person: new Set(people) }

  it('mixes the kinds from the start instead of finishing one first', () => {
    const { order, kinds } = rankPages(pages, filed, new Map(), new Set(), 20)
    const first = order.slice(0, 10).map((t) => kinds[t])
    expect(new Set(first)).toEqual(new Set(['world', 'place', 'person']))
    expect(Object.keys(kinds)).toHaveLength(20)
    expect(order).toHaveLength(pages.length)
    expect(new Set(order).size).toBe(pages.length)
  })

  it('puts a short page everything links to ahead of a long one nothing does', () => {
    const { order } = rankPages([page('Long', 50000), page('Capital', 300)], { place: new Set(['Long', 'Capital']) }, new Map([['Capital', 800]]), new Set(), 5)
    expect(order).toEqual(['Capital', 'Long'])
  })

  it('knows a member of a house for a person, and an episode for neither', () => {
    const { kinds } = rankPages([page('Ned'), page('Winter (episode)')], { faction: new Set(['Ned', 'Winter (episode)']), person: new Set(['Ned']) }, new Map(), new Set(), 5)
    expect(kinds).toEqual({ Ned: 'person' })
  })
})

describe('planEssentials', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('never walks into what the admin left out, or another kind of thing', async () => {
    vi.mocked(fetchMostLinked).mockResolvedValue(new Map())
    vi.mocked(fetchFrontPageLinks).mockResolvedValue(new Set())
    vi.mocked(listCategories).mockResolvedValue([{ title: 'Locations', pageCount: 5 }, { title: 'Characters', pageCount: 5 }])
    vi.mocked(listPagesInCategories).mockResolvedValue([page('Harbor')])
    const { kinds } = await planEssentials('api', [page('Harbor')], ['Characters'], 10)
    expect(kinds).toEqual({ Harbor: 'place' })
    expect(listPagesInCategories).toHaveBeenCalledTimes(1)
    expect(vi.mocked(listPagesInCategories).mock.calls[0].slice(1, 3)).toEqual([['Locations'], ['Characters', 'Characters']])
  })

  it('still ranks when the wiki answers nothing', async () => {
    for (const ask of [fetchMostLinked, fetchFrontPageLinks, listCategories]) vi.mocked(ask as any).mockRejectedValue(new Error('down'))
    expect(await planEssentials('api', [page('A', 1), page('B', 9)], [], 10)).toEqual({ order: ['B', 'A'], kinds: {} })
  })
})
