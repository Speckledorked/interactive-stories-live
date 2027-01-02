// src/lib/lore/mediaWikiClient.ts
// Talks to the MediaWiki Action API — the structured API that Fandom,
// wiki.gg, Wikipedia, and most other wiki hosts expose. Used for the "give
// me a wiki base URL and pull in the whole thing" lore import path.
//
// Deliberately NOT a generic web crawler: if a site isn't running
// MediaWiki, detectApiBase() returns null and the caller falls back to
// treating the URL as a single page instead.

import { extractFromHtml } from './htmlExtractor'
import { fetchPublicHttps, UnsafeOutboundUrlError } from '@/lib/safeOutboundUrl'

export interface WikiPageSummary {
  title: string
  /** Page size in bytes — the proxy for "how substantial is this page". */
  length: number
}

/** The wiki is refusing or failing requests right now; trying again later may work. */
export class WikiUnavailableError extends Error {}

const REQUEST_TIMEOUT_MS = 15_000
const RETRY_DELAYS_MS = [1000, 3000]
const MAX_RETRY_AFTER_MS = 10_000
const RETRYABLE_STATUS = new Set([429, 502, 503, 504])
const RETRYABLE_API_ERRORS = new Set(['ratelimited', 'maxlag', 'readonly'])

/**
 * One GET against the wiki's API. Returns null when the wiki answered but
 * the request is no good (404, a bad parameter); throws WikiUnavailableError
 * when it is throttling or unreachable even after waiting. Callers that page
 * through a list must not confuse the two: a list cut short by throttling
 * looks exactly like a small wiki.
 */
async function wikiGet(apiBase: string, params: Record<string, string>): Promise<any | null> {
  const url = `${apiBase}?${new URLSearchParams({ ...params, format: 'json' }).toString()}`
  let problem = ''

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    let waitMs = RETRY_DELAYS_MS[attempt] ?? 0
    try {
      const res = await fetchPublicHttps(url, {
        headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (res.ok) {
        const data = await res.json()
        const code = data?.error?.code
        if (!RETRYABLE_API_ERRORS.has(code)) return code ? null : data
        problem = code
      } else {
        if (!RETRYABLE_STATUS.has(res.status)) return null
        problem = `HTTP ${res.status}`
        const retryAfter = Number(res.headers?.get('retry-after'))
        if (retryAfter > 0) waitMs = Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS)
      }
    } catch (error) {
      if (error instanceof UnsafeOutboundUrlError) throw error
      problem = error instanceof Error ? error.message : String(error)
    }
    if (attempt < RETRY_DELAYS_MS.length) await new Promise(resolve => setTimeout(resolve, waitMs))
  }
  throw new WikiUnavailableError(`The wiki stopped responding (${problem})`)
}

/**
 * Follow a paginated query to its end. `onBatch` returns false to stop
 * early. An empty batch is not the end — some wikis return one with a
 * `continue` still attached — so only a missing `continue` is.
 */
async function wikiGetAll(
  apiBase: string,
  params: Record<string, string>,
  onBatch: (query: any) => boolean
): Promise<void> {
  let cursor: Record<string, string> = {}
  for (let request = 0; request < MAX_LIST_REQUESTS; request++) {
    const data = await wikiGet(apiBase, { ...params, ...cursor })
    if (!data) {
      if (request === 0) return
      throw new WikiUnavailableError('The wiki stopped partway through listing its pages')
    }
    if (!onBatch(data.query ?? {})) return
    if (!data.continue) return
    cursor = data.continue
  }
}

const MAX_LIST_REQUESTS = 500

export interface WikiCategorySummary {
  /** Bare category name, e.g. "Characters" — no "Category:" prefix. */
  title: string
  /** Member article count (list=allcategories' acprop=size, "pages" field) — lets an admin gauge impact before excluding it. */
  pageCount: number
}

const CANDIDATE_API_PATHS = ['/api.php', '/w/api.php']

/**
 * How many layers of wrapper to peel. A share sheet around a search
 * result is two; beyond that is vanishingly rare, and the cap is what
 * stops a parameter pointing at its own URL from looping forever.
 */
const UNWRAP_DEPTH = 3

/**
 * The URL as given, followed by any http(s) URLs carried inside its query
 * string — outermost first, de-duplicated.
 *
 * Search engines and share sheets hand out wrapped links. Copying a
 * result on a phone yields `https://www.google.com/url?q=<real url>&usg=…`,
 * whose origin is `https://www.google.com`. Nothing downstream can
 * recover from that: API detection probes google.com for `api.php`, and
 * title extraction sees the path `/url` rather than `/wiki/Something`.
 *
 * This is not hypothetical. A reader pasted exactly such a link for a
 * fandom wiki that imports 150 pages without complaint when unwrapped,
 * and was told their wiki "does not look like a MediaWiki-based wiki" —
 * advice that sent them to the single-page importer, which read the same
 * path and failed the same way.
 *
 * Callers try these IN ORDER and keep the first that works, so a real
 * wiki is never second-guessed: a site whose own URL legitimately carries
 * a link in a parameter (`?returnto=https://…` on a login redirect) still
 * resolves from the URL as given, and the nested candidates are reached
 * only once that has already failed.
 */
export function urlUnwrapCandidates(inputUrl: string): string[] {
  const candidates = [inputUrl]
  let frontier = [inputUrl]

  for (let depth = 0; depth < UNWRAP_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = []
    for (const current of frontier) {
      let params: URLSearchParams
      try {
        params = new URL(current).searchParams
      } catch {
        continue
      }
      for (const value of params.values()) {
        if (!/^https?:\/\//i.test(value)) continue
        try {
          new URL(value)
        } catch {
          continue
        }
        if (candidates.includes(value)) continue
        candidates.push(value)
        next.push(value)
      }
    }
    frontier = next
  }

  return candidates
}

/**
 * Given any URL pointing somewhere on a wiki (its main page, an article, or
 * just its domain root), find that wiki's MediaWiki Action API endpoint.
 * Returns null if the site doesn't appear to run MediaWiki.
 */
async function probeOrigin(url: string): Promise<string | null> {
  let origin: string
  try {
    origin = new URL(url).origin
  } catch {
    return null
  }

  for (const path of CANDIDATE_API_PATHS) {
    const candidate = `${origin}${path}`
    try {
      const res = await fetchPublicHttps(`${candidate}?action=query&meta=siteinfo&format=json`, {
        headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
      })
      if (!res.ok) continue
      const data = await res.json()
      if (data?.query?.general?.sitename) {
        return candidate
      }
    } catch {
      continue
    }
  }
  return null
}

export async function detectApiBase(inputUrl: string): Promise<string | null> {
  for (const candidate of urlUnwrapCandidates(inputUrl)) {
    const found = await probeOrigin(candidate)
    if (found) return found
  }
  return null
}

/**
 * Every article on the wiki with its length, up to `maxPages`. Lengths come
 * back in the same request as the titles, which is what makes looking at a
 * whole wiki affordable. Namespace 0 = articles only (no Talk:, User:, File:);
 * redirects are left out, since they'd import the same text again under
 * another name.
 */
export async function listAllPages(apiBase: string, maxPages: number): Promise<WikiPageSummary[]> {
  const pages: WikiPageSummary[] = []
  await wikiGetAll(
    apiBase,
    {
      action: 'query',
      generator: 'allpages',
      gaplimit: '500',
      gapnamespace: '0',
      gapfilterredir: 'nonredirects',
      prop: 'info',
    },
    query => {
      for (const p of Object.values(query.pages ?? {}) as any[]) {
        if (p?.title) pages.push({ title: p.title, length: p.length ?? 0 })
      }
      return pages.length < maxPages
    }
  )
  return pages.slice(0, maxPages)
}

const CATEGORY_DEPTH = 3
const MAX_CATEGORIES_WALKED = 300
const CATEGORY_CONCURRENCY = 4

function categoryKey(title: string): string {
  return title.replace(/^Category:/i, '').replace(/_/g, ' ').trim()
}

/**
 * Articles in the given categories and their subcategories. Wikis file most
 * pages under a subcategory ("Locations" holds "Cities", which holds the
 * pages), so a category's direct members alone would miss most of it. Never
 * descends into `excluded`. Depth and count are capped because category
 * trees loop and wander off topic.
 */
export async function listPagesInCategories(
  apiBase: string,
  categories: string[],
  excluded: string[],
  maxPages: number,
  maxCategories = MAX_CATEGORIES_WALKED
): Promise<WikiPageSummary[]> {
  const pages = new Map<string, WikiPageSummary>()
  const seen = new Set(excluded.map(categoryKey))
  let level: string[] = []
  const enqueue = (title: string, into: string[]) => {
    const key = categoryKey(title)
    if (!key || seen.has(key)) return
    seen.add(key)
    into.push(key)
  }
  categories.forEach(c => enqueue(c, level))
  let walked = 0

  for (let depth = 0; depth <= CATEGORY_DEPTH && level.length > 0; depth++) {
    const next: string[] = []
    for (let i = 0; i < level.length && walked < maxCategories && pages.size < maxPages; i += CATEGORY_CONCURRENCY) {
      const group = level.slice(i, i + CATEGORY_CONCURRENCY)
      walked += group.length
      await Promise.all(group.map(category => wikiGetAll(
        apiBase,
        {
          action: 'query',
          generator: 'categorymembers',
          gcmtitle: `Category:${category}`,
          gcmnamespace: '0|14',
          gcmlimit: '500',
          prop: 'info',
        },
        query => {
          for (const p of Object.values(query.pages ?? {}) as any[]) {
            if (!p?.title) continue
            if (p.ns === 14) enqueue(p.title, next)
            else if (p.redirect === undefined) pages.set(p.title, { title: p.title, length: p.length ?? 0 })
          }
          return pages.size < maxPages
        }
      )))
    }
    level = next
  }
  return Array.from(pages.values()).slice(0, maxPages)
}

/** How many pages link to each of the wiki's most linked articles. Empty
 *  where the wiki does not keep that list. */
export async function fetchMostLinked(apiBase: string, max = 5000): Promise<Map<string, number>> {
  const links = new Map<string, number>()
  await wikiGetAll(
    apiBase,
    { action: 'query', list: 'querypage', qppage: 'Mostlinked', qplimit: '500' },
    query => {
      for (const p of query.querypage?.results ?? []) {
        if (p?.ns === 0 && p.title) links.set(p.title, Number(p.value) || 0)
      }
      return links.size < max
    }
  )
  return links
}

/** Articles the wiki's front page points at. */
export async function fetchFrontPageLinks(apiBase: string): Promise<Set<string>> {
  const links = new Set<string>()
  const site = await wikiGet(apiBase, { action: 'query', meta: 'siteinfo', siprop: 'general' })
  const front = site?.query?.general?.mainpage
  if (!front) return links
  await wikiGetAll(
    apiBase,
    { action: 'query', titles: front, redirects: '1', prop: 'links', plnamespace: '0', pllimit: '500' },
    query => {
      for (const page of Object.values(query.pages ?? {}) as any[]) {
        for (const l of page?.links ?? []) if (l?.title) links.add(l.title)
      }
      return true
    }
  )
  return links
}

export interface WikiMap {
  title: string
  /** Where each marker is. x runs east and y runs south, whatever the wiki's own axes. */
  markers: Array<{ name: string; x: number; y: number }>
}

const MAX_WIKI_MAPS = 20

/** The interactive maps a wiki keeps (Fandom's "Map:" pages), read as
 *  positions only. None on a wiki without them. */
export async function fetchWikiMaps(apiBase: string): Promise<WikiMap[]> {
  const site = await wikiGet(apiBase, { action: 'query', meta: 'siteinfo', siprop: 'namespaces' })
  const spaces = Object.values(site?.query?.namespaces ?? {}) as any[]
  const space = spaces.find(n => n?.canonical === 'Map' || n?.['*'] === 'Map')
  if (!space) return []
  const maps: WikiMap[] = []
  let read = 0
  await wikiGetAll(
    apiBase,
    { action: 'query', generator: 'allpages', gapnamespace: String(space.id), gaplimit: '5', prop: 'revisions', rvprop: 'content', rvslots: 'main' },
    query => {
      for (const page of Object.values(query.pages ?? {}) as any[]) {
        read++
        const revision = page?.revisions?.[0]
        const map = readWikiMap(String(page?.title ?? '').replace(/^[^:]+:/, ''), revision?.slots?.main?.['*'] ?? revision?.['*'])
        if (map) maps.push(map)
      }
      return read < MAX_WIKI_MAPS
    }
  )
  return maps
}

/** Pure. Null for anything that is not a map with places on it. */
export function readWikiMap(title: string, source: unknown): WikiMap | null {
  let raw: any
  try {
    raw = JSON.parse(String(source))
  } catch {
    return null
  }
  if (!Array.isArray(raw?.markers)) return null
  const across = raw.coordinateOrder === 'xy' ? 0 : 1
  const south = raw.origin === 'top-left' ? 1 : -1
  const markers = raw.markers.flatMap((m: any) => {
    const x = Number(m?.position?.[across])
    const y = Number(m?.position?.[1 - across])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return []
    const names = [m.popup?.title, m.popup?.link?.label, m.popup?.link?.url]
      .filter((n: unknown): n is string => typeof n === 'string')
      .map((n: string) => n.replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0].replace(/_/g, ' ').trim())
    return [...new Set<string>(names)].filter(n => n && !/^https?:/i.test(n)).map(name => ({ name, x, y: south * y }))
  })
  return markers.length > 0 ? { title, markers } : null
}

/**
 * Fetch the plain-text extract (rendered article text, no wikitext markup)
 * for one or more page titles in a single request. MediaWiki caps
 * multi-title extract requests, so callers should batch in groups of ~20.
 *
 * `prop=extracts` needs the TextExtracts extension, which is NOT a given —
 * confirmed empirically against Fandom (harrypotter.fandom.com,
 * leagueoflegends.fandom.com, and others all reject it as an unrecognized
 * parameter, while Wikipedia supports it fine). Since Fandom is the single
 * most likely wiki host a MythOS user actually points this at, any title
 * this call comes back empty for is retried individually through
 * fetchPageViaParse below — action=parse is a core API action every
 * MediaWiki install has, unlike TextExtracts. Without this fallback, a
 * whole-wiki import against a TextExtracts-less wiki silently succeeds
 * with pagesDone === pagesFound and zero entries created.
 */
export async function fetchExtracts(apiBase: string, titles: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (titles.length === 0) return result

  let unavailable: WikiUnavailableError | null = null
  try {
    const data = await wikiGet(apiBase, {
      action: 'query',
      prop: 'extracts',
      explaintext: '1',
      titles: titles.join('|'),
    })
    for (const page of Object.values(data?.query?.pages ?? {}) as any[]) {
      if (page?.title && typeof page.extract === 'string' && page.extract.trim()) {
        result.set(page.title, page.extract)
      }
    }
  } catch (error) {
    // Falls through to the per-title fallback below for every title.
    if (!(error instanceof WikiUnavailableError)) throw error
  }

  const missing = titles.filter(title => !result.has(title))
  await Promise.all(missing.map(async title => {
    try {
      const text = await parsePage(apiBase, title)
      if (text?.trim()) result.set(title, text)
    } catch (error) {
      if (!(error instanceof WikiUnavailableError)) throw error
      unavailable = error
    }
  }))

  // Nothing at all came back and the wiki was refusing us: stop here so the
  // import resumes from this batch later, instead of counting it as done.
  if (result.size === 0 && unavailable) throw unavailable

  return result
}

/**
 * Extract a MediaWiki page title from a canonical article URL (the
 * ".../wiki/Page_Title" shape every MediaWiki site uses, Fandom included).
 * Returns null for a URL that isn't an article link (e.g. just the wiki's
 * root, or a query-string-based URL some older installs use).
 */
export function pageTitleFromUrl(url: string): string | null {
  for (const candidate of urlUnwrapCandidates(url)) {
    try {
      const { pathname } = new URL(candidate)
      const match = pathname.match(/\/wiki\/(.+)$/)
      if (!match) continue
      const decoded = decodeURIComponent(match[1]).replace(/_/g, ' ')
      const title = decoded.trim()
      if (title) return title
    } catch {
      continue
    }
  }
  return null
}

/**
 * Render one page via action=parse and pull its plain text out of the
 * rendered HTML with the same cheerio-based extractor the single-URL
 * importer uses for arbitrary web pages. The universal fallback for a wiki
 * without TextExtracts (see fetchExtracts above) — every MediaWiki install
 * supports action=parse, since it's what the wiki's own page-view feature
 * is built on.
 */
export async function fetchPageViaParse(apiBase: string, title: string): Promise<string | null> {
  try {
    return await parsePage(apiBase, title)
  } catch {
    return null
  }
}

async function parsePage(apiBase: string, title: string): Promise<string | null> {
  const data = await wikiGet(apiBase, { action: 'parse', page: title, prop: 'text' })
  const html = data?.parse?.text?.['*']
  if (typeof html !== 'string' || !html.trim()) return null
  return extractFromHtml(html, title).text
}

/**
 * List every real content category on the wiki (namespace 14, i.e.
 * "Category:" pages), with member-article counts, so an admin can pick
 * which to import or leave out from the real list instead of typing names.
 * The API returns them alphabetically, so the ceiling is high enough that
 * the big ones aren't cut off by their first letter.
 */
export async function listCategories(apiBase: string, maxCategories = 10_000): Promise<WikiCategorySummary[]> {
  const categories: WikiCategorySummary[] = []
  await wikiGetAll(
    apiBase,
    { action: 'query', list: 'allcategories', aclimit: '500', acprop: 'size' },
    query => {
      for (const c of query.allcategories ?? []) {
        if (c?.['*']) categories.push({ title: c['*'], pageCount: typeof c.pages === 'number' ? c.pages : 0 })
      }
      return categories.length < maxCategories
    }
  )
  return categories.slice(0, maxCategories)
}

/**
 * Resolve a bare category name (no "Category:" prefix — matches what
 * listCategories above returns) to its direct member article titles. Used
 * at crawl time to turn an admin's excluded categories into the actual page
 * titles to skip — namespace 0 only, so subcategory/file members don't leak in.
 */
export async function fetchCategoryMembers(
  apiBase: string,
  categoryTitle: string,
  maxMembers = 50_000
): Promise<string[]> {
  const members: string[] = []
  await wikiGetAll(
    apiBase,
    {
      action: 'query',
      list: 'categorymembers',
      cmtitle: `Category:${categoryKey(categoryTitle)}`,
      cmnamespace: '0',
      cmlimit: '500',
    },
    query => {
      for (const m of query.categorymembers ?? []) {
        if (m?.title) members.push(m.title)
      }
      return members.length < maxMembers
    }
  )
  return members.slice(0, maxMembers)
}
