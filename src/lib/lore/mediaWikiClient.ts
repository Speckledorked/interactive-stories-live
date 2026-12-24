// src/lib/lore/mediaWikiClient.ts
// Talks to the MediaWiki Action API — the structured API that Fandom,
// wiki.gg, Wikipedia, and most other wiki hosts expose. Used for the "give
// me a wiki base URL and pull in the whole thing" lore import path.
//
// Deliberately NOT a generic web crawler: if a site isn't running
// MediaWiki, detectApiBase() returns null and the caller falls back to
// treating the URL as a single page instead.

import { extractFromHtml } from './htmlExtractor'

export interface WikiPageSummary {
  pageId: number
  title: string
}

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
      const res = await fetch(`${candidate}?action=query&meta=siteinfo&format=json`, {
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
 * List every content page on the wiki, paginating through `apcontinue`
 * until exhausted or `maxPages` is reached. Namespace 0 = main/article
 * namespace only (skips Talk:, User:, Category:, File:, etc.).
 */
export async function listAllPages(apiBase: string, maxPages = 500): Promise<WikiPageSummary[]> {
  const pages: WikiPageSummary[] = []
  let apcontinue: string | undefined

  while (pages.length < maxPages) {
    const params = new URLSearchParams({
      action: 'query',
      list: 'allpages',
      aplimit: '500',
      apnamespace: '0',
      format: 'json',
    })
    if (apcontinue) params.set('apcontinue', apcontinue)

    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (!res.ok) break
    const data = await res.json()

    const batch = data?.query?.allpages
    if (!Array.isArray(batch) || batch.length === 0) break
    for (const p of batch) {
      if (p?.pageid != null && p?.title) {
        pages.push({ pageId: p.pageid, title: p.title })
      }
    }

    apcontinue = data?.continue?.apcontinue
    if (!apcontinue) break
  }

  return pages.slice(0, maxPages)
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

  const params = new URLSearchParams({
    action: 'query',
    prop: 'extracts',
    explaintext: '1',
    titles: titles.join('|'),
    format: 'json',
  })

  try {
    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (res.ok) {
      const data = await res.json()
      const pages = data?.query?.pages
      if (pages && typeof pages === 'object') {
        for (const page of Object.values(pages) as any[]) {
          if (page?.title && typeof page.extract === 'string' && page.extract.trim()) {
            result.set(page.title, page.extract)
          }
        }
      }
    }
  } catch {
    // Falls through to the per-title fallback below for every title.
  }

  const missing = titles.filter(title => !result.has(title))
  if (missing.length > 0) {
    const fallbacks = await Promise.all(missing.map(title => fetchPageViaParse(apiBase, title)))
    fallbacks.forEach((text, i) => {
      if (text && text.trim()) result.set(missing[i], text)
    })
  }

  return result
}

/**
 * Fetch each candidate title's page length (bytes) via the core prop=info
 * action, batched the same way fetchExtracts batches prop=extracts.
 * prop=info needs no extension — unlike MediaWiki's actual "most linked"
 * mechanism (list=querypage&qppage=Mostlinked), which depends on the
 * QueryPage extension's periodically-rebuilt maintenance cache and is
 * frequently stale or disabled on Fandom specifically (the primary host
 * this import path targets, per fetchExtracts' own comment above) — page
 * length is a reliable, universally-supported proxy for "how substantial
 * is this page" with no such dependency.
 */
async function fetchPageLengths(apiBase: string, titles: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  if (titles.length === 0) return result

  const params = new URLSearchParams({
    action: 'query',
    prop: 'info',
    titles: titles.join('|'),
    format: 'json',
  })

  try {
    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (res.ok) {
      const data = await res.json()
      const pages = data?.query?.pages
      if (pages && typeof pages === 'object') {
        for (const page of Object.values(pages) as any[]) {
          if (page?.title && typeof page.length === 'number') {
            result.set(page.title, page.length)
          }
        }
      }
    }
  } catch {
    // Titles that don't get a length just sort to the back below — fail
    // open, don't let a length-lookup error abort ranking entirely.
  }

  return result
}

/**
 * Rank candidate pages by real content length (descending) instead of the
 * alphabetical order listAllPages returns them in, so a hard cap on how
 * many pages get imported (WIKI_MAX_PAGES) selects the most substantial
 * pages rather than whatever happens to sort first by title. A candidate
 * whose length couldn't be fetched sorts to the back rather than being
 * dropped, so a partial length-lookup failure degrades ranking quality
 * instead of losing pages outright.
 */
export async function rankPagesByLength(
  apiBase: string,
  candidates: WikiPageSummary[],
  batchSize = 20
): Promise<WikiPageSummary[]> {
  const lengths = new Map<string, number>()
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize)
    const batchLengths = await fetchPageLengths(apiBase, batch.map(p => p.title))
    for (const [title, length] of batchLengths) lengths.set(title, length)
  }

  return [...candidates].sort((a, b) => (lengths.get(b.title) ?? -1) - (lengths.get(a.title) ?? -1))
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
  const params = new URLSearchParams({ action: 'parse', page: title, prop: 'text', format: 'json' })
  try {
    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (!res.ok) return null
    const data = await res.json()
    const html = data?.parse?.text?.['*']
    if (typeof html !== 'string' || !html.trim()) return null
    const { text } = extractFromHtml(html, title)
    return text
  } catch {
    return null
  }
}

/**
 * List every real content category on the wiki (namespace 14, i.e.
 * "Category:" pages), with member-article counts, so an admin can pick
 * ones to exclude from a crawl before it runs — e.g. skip "Characters"
 * on a wiki whose named cast the GM doesn't want, without typing names.
 * Paginates via list=allcategories the same way listAllPages does.
 */
export async function listCategories(apiBase: string, maxCategories = 500): Promise<WikiCategorySummary[]> {
  const categories: WikiCategorySummary[] = []
  let accontinue: string | undefined

  while (categories.length < maxCategories) {
    const params = new URLSearchParams({
      action: 'query',
      list: 'allcategories',
      aclimit: '500',
      acprop: 'size',
      format: 'json',
    })
    if (accontinue) params.set('accontinue', accontinue)

    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (!res.ok) break
    const data = await res.json()

    const batch = data?.query?.allcategories
    if (!Array.isArray(batch) || batch.length === 0) break
    for (const c of batch) {
      if (c?.['*']) categories.push({ title: c['*'], pageCount: typeof c.pages === 'number' ? c.pages : 0 })
    }

    accontinue = data?.continue?.accontinue
    if (!accontinue) break
  }

  return categories.slice(0, maxCategories)
}

/**
 * Resolve a bare category name (no "Category:" prefix — matches what
 * listCategories above returns) to its member article titles, via
 * list=categorymembers. Used at crawl time to turn an admin's excluded
 * category selections into the actual page titles to skip — namespace 0
 * only, matching listAllPages, so subcategory/file members don't leak in.
 */
export async function fetchCategoryMembers(
  apiBase: string,
  categoryTitle: string,
  maxMembers = 2000
): Promise<string[]> {
  const members: string[] = []
  let cmcontinue: string | undefined
  const fullTitle = categoryTitle.startsWith('Category:') ? categoryTitle : `Category:${categoryTitle}`

  while (members.length < maxMembers) {
    const params = new URLSearchParams({
      action: 'query',
      list: 'categorymembers',
      cmtitle: fullTitle,
      cmnamespace: '0',
      cmlimit: '500',
      format: 'json',
    })
    if (cmcontinue) params.set('cmcontinue', cmcontinue)

    const res = await fetch(`${apiBase}?${params.toString()}`, {
      headers: { 'User-Agent': 'MythOS-LoreImport/1.0' },
    })
    if (!res.ok) break
    const data = await res.json()

    const batch = data?.query?.categorymembers
    if (!Array.isArray(batch) || batch.length === 0) break
    for (const m of batch) {
      if (m?.title) members.push(m.title)
    }

    cmcontinue = data?.continue?.cmcontinue
    if (!cmcontinue) break
  }

  return members.slice(0, maxMembers)
}
