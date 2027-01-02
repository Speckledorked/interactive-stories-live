// src/lib/lore/__tests__/mediaWikiClient.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('node:dns/promises', () => ({
  default: { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) },
}))
import { detectApiBase, fetchFrontPageLinks, fetchMostLinked, fetchWikiMaps, readWikiMap, listAllPages, listPagesInCategories, WikiUnavailableError, listCategories, fetchCategoryMembers, fetchExtracts, fetchPageViaParse, pageTitleFromUrl, urlUnwrapCandidates } from '../mediaWikiClient'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('detectApiBase', () => {
  it('returns the api.php endpoint when siteinfo responds with a sitename', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ query: { general: { sitename: 'Harry Potter Wiki' } } }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await detectApiBase('https://harrypotter.fandom.com/wiki/Main_Page')
    expect(result).toBe('https://harrypotter.fandom.com/api.php')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('falls back to /w/api.php when /api.php fails', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ query: { general: { sitename: 'Some Wiki' } } }),
      })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await detectApiBase('https://example.org/wiki/Foo')
    expect(result).toBe('https://example.org/w/api.php')
  })

  it('returns null for a non-MediaWiki site', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    const result = await detectApiBase('https://example.com')
    expect(result).toBeNull()
  })

  it('returns null for an invalid URL', async () => {
    vi.stubGlobal('fetch', vi.fn())
    expect(await detectApiBase('not a url')).toBeNull()
  })
})

// The URL below is the one a reader actually pasted. Their import failed
// three times and told them their wiki was not a wiki; the same wiki,
// unwrapped, imports 150 pages. Kept verbatim so a regression reproduces
// the real failure rather than a tidied-up version of it.
const GOOGLE_WRAPPED =
  'https://www.google.com/url?opi=89978449&q=https://he-who-fights-with-monsters.fandom.com/wiki/He_Who_Fights_with_Monsters_Wiki&sa=U&sqi=2&ved=2ahUKEwj8vvDJv92YAxVfFlkFHZIyAXUQFnoECC4QAQ&usg=AOvVaw3Gptzizv6_vpqzfnc1VAQl'

describe('urlUnwrapCandidates', () => {
  it('returns the URL as given first, so a real wiki is never second-guessed', () => {
    const plain = 'https://harrypotter.fandom.com/wiki/Main_Page'
    expect(urlUnwrapCandidates(plain)[0]).toBe(plain)
  })

  it('finds the destination inside a search-engine wrapper', () => {
    expect(urlUnwrapCandidates(GOOGLE_WRAPPED)).toContain(
      'https://he-who-fights-with-monsters.fandom.com/wiki/He_Who_Fights_with_Monsters_Wiki'
    )
  })

  it('ignores query parameters that are not URLs', () => {
    expect(urlUnwrapCandidates('https://wiki.example.com/index.php?title=Foo&oldid=12')).toEqual([
      'https://wiki.example.com/index.php?title=Foo&oldid=12',
    ])
  })

  it('terminates on a parameter that points at its own URL', () => {
    const selfRef = 'https://example.com/a?next=https%3A%2F%2Fexample.com%2Fa'
    expect(() => urlUnwrapCandidates(selfRef)).not.toThrow()
    expect(urlUnwrapCandidates(selfRef).length).toBeLessThanOrEqual(4)
  })
})

describe('detectApiBase with wrapped URLs', () => {
  it('resolves a wiki whose URL arrived wrapped in a search-result link', async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.startsWith('https://he-who-fights-with-monsters.fandom.com/api.php')) {
        return { ok: true, json: async () => ({ query: { general: { sitename: 'HWFWM Wiki' } } }) }
      }
      return { ok: false, status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)

    expect(await detectApiBase(GOOGLE_WRAPPED)).toBe(
      'https://he-who-fights-with-monsters.fandom.com/api.php'
    )
  })

  it('still prefers the URL as given when that one is itself a wiki', async () => {
    // A login-style URL carrying a link in a parameter must resolve from
    // its own origin, not from the parameter.
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.startsWith('https://wiki.example.com/api.php')) {
        return { ok: true, json: async () => ({ query: { general: { sitename: 'Example' } } }) }
      }
      return { ok: false, status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)

    const withReturnTo = 'https://wiki.example.com/login?returnto=https://elsewhere.example.org/wiki/Page'
    expect(await detectApiBase(withReturnTo)).toBe('https://wiki.example.com/api.php')
  })
})

describe('pageTitleFromUrl with wrapped URLs', () => {
  it('reads the title through a search-result wrapper', () => {
    // The advice given when detection fails is "import it as a single
    // page instead" — which used to fail on the very same URL.
    expect(pageTitleFromUrl(GOOGLE_WRAPPED)).toBe('He Who Fights with Monsters Wiki')
  })
})

const ok = (body: unknown) => ({ ok: true, json: async () => body })

/** Answers each request from its own query params. */
function stubWiki(answer: (q: URLSearchParams) => unknown) {
  const spy = vi.fn(async (url: string) => ok(answer(new URL(url).searchParams)))
  vi.stubGlobal('fetch', spy)
  return spy
}

describe('listAllPages', () => {
  it('follows the cursor to the end, past an empty batch, and returns lengths', async () => {
    const spy = stubWiki(q => {
      if (!q.get('gapcontinue')) return { query: { pages: { 1: { title: 'Aa', length: 10 } } }, continue: { gapcontinue: 'M' } }
      if (q.get('gapcontinue') === 'M') return { continue: { gapcontinue: 'Z' } }
      return { query: { pages: { 2: { title: 'Zz', length: 900 } } } }
    })
    expect(await listAllPages('https://example.org/api.php', 100)).toEqual([
      { title: 'Aa', length: 10 },
      { title: 'Zz', length: 900 },
    ])
    expect(spy).toHaveBeenCalledTimes(3)
    expect(spy.mock.calls[0][0]).toContain('gapfilterredir=nonredirects')
  })

  it('stops at maxPages', async () => {
    stubWiki(() => ({ query: { pages: { 1: { title: 'A' }, 2: { title: 'B' } } }, continue: { gapcontinue: 'x' } }))
    expect(await listAllPages('https://example.org/api.php', 1)).toHaveLength(1)
  })

  it('waits and retries when throttled', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 429, headers: new Headers({ 'retry-after': '2' }) })
        .mockResolvedValueOnce(ok({ query: { pages: { 1: { title: 'A', length: 1 } } } })))
      const result = listAllPages('https://example.org/api.php', 10)
      await vi.runAllTimersAsync()
      expect(await result).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails rather than passing off half a list as the whole wiki', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(ok({ query: { pages: { 1: { title: 'A' } } }, continue: { gapcontinue: 'B' } }))
      .mockResolvedValue({ ok: false, status: 500 }))
    await expect(listAllPages('https://example.org/api.php', 10)).rejects.toThrow(WikiUnavailableError)
  })
})

describe('listPagesInCategories', () => {
  it('walks subcategories, survives a loop, and drops redirects and duplicates', async () => {
    const tree: Record<string, any[]> = {
      'Category:Locations': [{ ns: 0, title: 'Map', length: 5 }, { ns: 14, title: 'Category:Cities' }],
      'Category:Cities': [
        { ns: 0, title: 'Greenstone', length: 50 },
        { ns: 0, title: 'Map', length: 5 },
        { ns: 0, title: 'Old Name', length: 1, redirect: '' },
        { ns: 14, title: 'Category:Locations' },
      ],
    }
    const spy = stubWiki(q => ({ query: { pages: tree[q.get('gcmtitle')!] } }))
    const pages = await listPagesInCategories('https://example.org/api.php', ['Locations'], [], 100)
    expect(pages.map(p => p.title).sort()).toEqual(['Greenstone', 'Map'])
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('never descends into an excluded category', async () => {
    stubWiki(q => ({ query: { pages: q.get('gcmtitle') === 'Category:Locations'
      ? [{ ns: 14, title: 'Category:Episode locations' }]
      : [{ ns: 0, title: 'Filler' }] } }))
    expect(await listPagesInCategories('https://example.org/api.php', ['Locations'], ['Episode_locations'], 100)).toEqual([])
  })
})

describe('listCategories', () => {
  it('paginates via accontinue and returns title + pageCount for each category', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: { allcategories: [{ '*': 'Characters', size: 11, pages: 11 }] },
          continue: { accontinue: 'Locations' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: { allcategories: [{ '*': 'Locations', size: 40, pages: 40 }] },
        }),
      })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await listCategories('https://example.org/api.php')
    expect(result).toEqual([
      { title: 'Characters', pageCount: 11 },
      { title: 'Locations', pageCount: 40 },
    ])
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('stops at maxCategories', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        query: { allcategories: [{ '*': 'A', pages: 1 }, { '*': 'B', pages: 2 }] },
        continue: { accontinue: 'next' },
      }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await listCategories('https://example.org/api.php', 1)
    expect(result).toHaveLength(1)
  })

  it('returns [] when the API call fails, rather than throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    const result = await listCategories('https://example.org/api.php')
    expect(result).toEqual([])
  })
})

describe('fetchCategoryMembers', () => {
  it('returns member page titles, namespace-0 only, adding the Category: prefix if missing', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        query: { categorymembers: [{ title: 'Jason Asano' }, { title: 'Sera' }] },
      }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchCategoryMembers('https://example.org/api.php', 'Characters')
    expect(result).toEqual(['Jason Asano', 'Sera'])
    const calledUrl = fetchSpy.mock.calls[0][0] as string
    expect(calledUrl).toContain('cmtitle=Category%3ACharacters')
    expect(calledUrl).toContain('cmnamespace=0')
  })

  it('does not double-prefix a title that already says "Category:"', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ query: { categorymembers: [] } }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    await fetchCategoryMembers('https://example.org/api.php', 'Category:Characters')
    const calledUrl = fetchSpy.mock.calls[0][0] as string
    expect(calledUrl).toContain('cmtitle=Category%3ACharacters')
    expect(calledUrl).not.toContain('Category%3ACategory')
  })

  it('paginates via cmcontinue', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: { categorymembers: [{ title: 'A' }] },
          continue: { cmcontinue: 'next' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ query: { categorymembers: [{ title: 'B' }] } }),
      })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchCategoryMembers('https://example.org/api.php', 'Characters')
    expect(result).toEqual(['A', 'B'])
  })

  it('returns [] when the API call fails, rather than throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    const result = await fetchCategoryMembers('https://example.org/api.php', 'Characters')
    expect(result).toEqual([])
  })
})

describe('fetchExtracts', () => {
  it('returns a title->text map, skipping empty extracts', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        query: {
          pages: {
            '1': { title: 'Essence Magic', extract: 'Magic drawn from the world essence.' },
            '2': { title: 'Empty Page', extract: '' },
          },
        },
      }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchExtracts('https://example.org/api.php', ['Essence Magic', 'Empty Page'])
    expect(result.get('Essence Magic')).toBe('Magic drawn from the world essence.')
    expect(result.has('Empty Page')).toBe(false)
  })

  it('returns an empty map for an empty titles list without calling fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const result = await fetchExtracts('https://example.org/api.php', [])
    expect(result.size).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('falls back to action=parse for a wiki without the TextExtracts extension (confirmed live against Fandom)', async () => {
    // Real shape Fandom's api.php actually returns for prop=extracts: a
    // warning that the parameter is unrecognized, and pages with no
    // extract field at all -- not an error, just silently no content.
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          warnings: { main: { '*': 'Unrecognized parameter: explaintext.' } },
          query: { pages: { '1': { pageid: 1, title: 'Hogwarts' } } },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          parse: { title: 'Hogwarts', text: { '*': '<div id="mw-content-text"><h1>Hogwarts</h1><p>A school of magic.</p></div>' } },
        }),
      })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchExtracts('https://harrypotter.fandom.com/api.php', ['Hogwarts'])
    expect(result.get('Hogwarts')).toContain('A school of magic.')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('does not fall back for a title the batched call already returned content for', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ query: { pages: { '1': { title: 'Essence Magic', extract: 'Real extract text.' } } } }),
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchExtracts('https://example.org/api.php', ['Essence Magic'])
    expect(result.get('Essence Magic')).toBe('Real extract text.')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('does not throw when the batched extracts call itself fails', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ parse: { text: { '*': '<h1>T</h1><p>Fallback text.</p>' } } }),
      })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await fetchExtracts('https://example.org/api.php', ['T'])
    expect(result.get('T')).toContain('Fallback text.')
  })
})

describe('fetchExtracts when the wiki refuses everything', () => {
  it('throws, so the batch is retried later instead of counted as done', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }))
      const result = expect(fetchExtracts('https://example.org/api.php', ['A', 'B'])).rejects.toThrow(WikiUnavailableError)
      await vi.runAllTimersAsync()
      await result
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('pageTitleFromUrl', () => {
  it('extracts and decodes a title from a canonical wiki URL', () => {
    expect(pageTitleFromUrl('https://licanius.fandom.com/wiki/Category:Characters')).toBe('Category:Characters')
    expect(pageTitleFromUrl('https://example.fandom.com/wiki/The_Unbound_Empire')).toBe('The Unbound Empire')
  })

  it('URL-decodes percent-encoded characters', () => {
    expect(pageTitleFromUrl('https://example.fandom.com/wiki/Caf%C3%A9_Society')).toBe('Café Society')
  })

  it('returns null for a URL with no /wiki/ path segment', () => {
    expect(pageTitleFromUrl('https://example.fandom.com/')).toBeNull()
    expect(pageTitleFromUrl('https://example.com/blog/post')).toBeNull()
  })

  it('returns null for an invalid URL', () => {
    expect(pageTitleFromUrl('not a url')).toBeNull()
  })
})

describe('fetchPageViaParse', () => {
  it('renders the page and extracts plain text from it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        parse: { title: 'Hogwarts', text: { '*': '<div id="mw-content-text"><h1>Hogwarts</h1><p>A school of magic.</p></div>' } },
      }),
    }))

    const text = await fetchPageViaParse('https://harrypotter.fandom.com/api.php', 'Hogwarts')
    expect(text).toContain('A school of magic.')
  })

  it('returns null when the API call fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    expect(await fetchPageViaParse('https://example.org/api.php', 'Missing Page')).toBeNull()
  })

  it('returns null when the response has no rendered text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ parse: {} }) }))
    expect(await fetchPageViaParse('https://example.org/api.php', 'Empty')).toBeNull()
  })

  it('returns null when fetch throws', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
      const result = fetchPageViaParse('https://example.org/api.php', 'T')
      await vi.runAllTimersAsync()
      expect(await result).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what matters on a wiki', () => {
  const answer = (reply: (params: URLSearchParams) => unknown) =>
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => reply(new URL(url).searchParams) })))

  it('reads the most linked articles across pages of results, articles only', async () => {
    answer((q) => q.get('qpoffset')
      ? { query: { querypage: { results: [{ ns: 0, title: 'Tyrosh', value: '40' }] } } }
      : { continue: { qpoffset: 2 }, query: { querypage: { results: [{ ns: 0, title: 'Westeros', value: '900' }, { ns: 10, title: 'Template:Ref', value: '9999' }] } } })
    expect(await fetchMostLinked('https://w.example/api.php')).toEqual(new Map([['Westeros', 900], ['Tyrosh', 40]]))
  })

  it('reads what the front page links to', async () => {
    answer((q) => q.get('meta') ? { query: { general: { mainpage: 'Home' } } } : { query: { pages: { 1: { links: [{ ns: 0, title: 'Westeros' }] } } } })
    expect(await fetchFrontPageLinks('https://w.example/api.php')).toEqual(new Set(['Westeros']))
  })

  it('reads interactive maps, and none from a wiki without them', async () => {
    const map = JSON.stringify({ coordinateOrder: 'xy', origin: 'bottom-left', markers: [{ position: [10, 90], popup: { title: 'The Wall' } }] })
    answer((q) => q.get('meta')
      ? { query: { namespaces: { 0: { id: 0, '*': '' }, 2900: { id: 2900, canonical: 'Map', '*': 'Map' } } } }
      : { query: { pages: { 7: { title: 'Map:Westeros', revisions: [{ slots: { main: { '*': map } } }] } } } })
    expect(await fetchWikiMaps('https://w.example/api.php')).toEqual([{ title: 'Westeros', markers: [{ name: 'The Wall', x: 10, y: -90 }] }])
    answer(() => ({ query: { namespaces: { 0: { id: 0, '*': '' } } } }))
    expect(await fetchWikiMaps('https://w.example/api.php')).toEqual([])
  })

  it('turns every map the same way up, and takes the linked page as a name too', () => {
    const marker = { position: [90, 10], popup: { title: 'Wall', link: { url: 'The_Wall#History', label: 'Read more' } } }
    expect(readWikiMap('A', JSON.stringify({ origin: 'top-left', markers: [marker] }))!.markers)
      .toEqual(['Wall', 'Read more', 'The Wall'].map((name) => ({ name, x: 10, y: 90 })))
    expect(readWikiMap('B', 'not json')).toBeNull()
    expect(readWikiMap('C', JSON.stringify({ markers: [{ position: 'x' }, null] }))).toBeNull()
  })
})
