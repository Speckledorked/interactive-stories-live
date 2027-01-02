// src/lib/lore/loreImportService.ts
// Orchestrates one LoreImportJob to completion: fetch/parse the source
// (pasted text / a single URL / an entire MediaWiki wiki), chunk it, embed
// each chunk, and store it as searchable LoreEntry rows — the same
// chunk-and-embed shape CampaignMemory uses for play history, but for
// static world-bible content.
//
// Pure orchestration lives here; retry/status-transition bookkeeping lives
// in loreQueue.ts (mirrors resolutionQueue.ts's job lifecycle).

import { createHash } from 'crypto'
import { prisma } from '@/lib/prisma'
import type { LoreImportJob } from '@prisma/client'
import { embedBatchWithCostTracking, embedWithCostTracking } from '@/lib/ai/embeddingService'
import { chunkText, type TextChunk } from './textChunker'
import { extractFromHtml } from './htmlExtractor'
import { detectApiBase, listAllPages, listPagesInCategories, fetchCategoryMembers, fetchExtracts, fetchPageViaParse, pageTitleFromUrl } from './mediaWikiClient'
import { planEssentials, type LoreKind } from './essentials'
import { WIKI_CANDIDATE_CEILING, WIKI_MAX_PAGES, WIKI_PAGES_BEFORE_RESEED } from './limits'
import { assertPublicHttpsUrl, fetchPublicHttps } from '@/lib/safeOutboundUrl'

const WIKI_EXTRACT_BATCH_SIZE = 20
/** On the first chunk of an essential page, which is where a wiki says what the thing is. */
export const LEAD_TAG = 'lead'

/** 'more' = progress is saved and another worker run should carry on. */
export type ImportOutcome = { status: 'done' } | { status: 'more'; pagesDone: number }

/**
 * Fetch, chunk, embed, and store one job's source material. A wiki crawl
 * stops between batches once `deadlineMs` passes and reports 'more';
 * everything else finishes in one go. Throws on unrecoverable failure — the
 * caller (loreQueue) handles retry bookkeeping.
 */
export async function runLoreImport(job: LoreImportJob, deadlineMs = Infinity): Promise<ImportOutcome> {
  switch (job.sourceType) {
    case 'PASTE':
      await importPaste(job)
      return { status: 'done' }
    case 'URL':
      await importUrl(job)
      return { status: 'done' }
    case 'WIKI':
      return importWiki(job, deadlineMs)
    default:
      throw new Error(`Unknown lore source type: ${job.sourceType}`)
  }
}

async function importPaste(job: LoreImportJob): Promise<void> {
  const text = job.rawText || ''
  if (!text.trim()) throw new Error('No text to import')

  await prisma.loreImportJob.update({ where: { id: job.id }, data: { pagesFound: 1 } })

  const chunks = chunkText(text, job.sourceTitle || 'Pasted Lore')
  const stored = await storeLoreChunks(job.campaignId, job.id, chunks)

  await prisma.loreImportJob.update({
    where: { id: job.id },
    data: { pagesDone: 1, entriesCreated: { increment: stored } },
  })
}

async function importUrl(job: LoreImportJob): Promise<void> {
  const rawUrl = job.sourceUrl
  if (!rawUrl) throw new Error('No URL to import')
  const url = (await assertPublicHttpsUrl(rawUrl)).toString()
  if (url !== rawUrl) {
    await prisma.loreImportJob.update({ where: { id: job.id }, data: { sourceUrl: url } })
  }

  await prisma.loreImportJob.update({ where: { id: job.id }, data: { pagesFound: 1 } })

  const page = await fetchSinglePage(url, job.sourceTitle)
  if (!page.text.trim()) throw new Error('No readable text found at that URL')

  const chunks = chunkText(page.text, job.sourceTitle || page.title)
  const stored = await storeLoreChunks(job.campaignId, job.id, chunks.map(c => ({ ...c, sourceUrl: url })))

  await prisma.loreImportJob.update({
    where: { id: job.id },
    data: { pagesDone: 1, entriesCreated: { increment: stored } },
  })
}

/**
 * Fetch one page's readable text for the single-URL import path,
 * preferring the source wiki's own MediaWiki API when the URL points at
 * one. Confirmed live against Fandom: a direct fetch of a wiki page's HTML
 * (e.g. ".../wiki/Category:Characters") gets a flat 403 from Fandom's
 * Cloudflare bot protection regardless of User-Agent — including a full
 * browser User-Agent string — while that same wiki's api.php stays open.
 * A single-page URL pointed at any MediaWiki wiki (Fandom above all —
 * it's the most common host for exactly the fan-lore pages this feature
 * targets) now goes through the API instead of hitting that wall.
 */
async function fetchSinglePage(url: string, sourceTitle?: string | null): Promise<{ title: string; text: string }> {
  const apiBase = await detectApiBase(url)
  const pageTitle = apiBase ? pageTitleFromUrl(url) : null

  if (apiBase && pageTitle) {
    const text = await fetchPageViaParse(apiBase, pageTitle)
    if (text && text.trim()) {
      return { title: sourceTitle || pageTitle, text }
    }
  }

  // Not a MediaWiki site, or the API-based fetch came back empty — fall
  // back to fetching the page's own HTML directly, exactly as before.
  let res: Response
  try {
    res = await fetchPublicHttps(url, { headers: { 'User-Agent': 'MythOS-LoreImport/1.0' } })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not fetch ${url}: ${detail}`)
  }
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`)
  const html = await res.text()
  return extractFromHtml(html, sourceTitle || url)
}

async function importWiki(job: LoreImportJob, deadlineMs: number): Promise<ImportOutcome> {
  const rawBaseUrl = job.sourceUrl
  if (!rawBaseUrl) throw new Error('No wiki URL to import')
  const baseUrl = (await assertPublicHttpsUrl(rawBaseUrl)).toString()
  if (baseUrl !== rawBaseUrl) {
    await prisma.loreImportJob.update({ where: { id: job.id }, data: { sourceUrl: baseUrl } })
  }

  const apiBase = await detectApiBase(baseUrl)
  if (!apiBase) {
    throw new Error('That URL does not look like a MediaWiki-based wiki (no api.php found) — try importing it as a single page instead')
  }

  // The page list is chosen once and saved. Later runs of the same job read
  // it back, so a wiki edited mid-import can't shift pages under the cursor.
  let pages = job.plannedPages
  let kinds = (job.pageKinds ?? {}) as Record<string, LoreKind>
  let pagesDone = job.pagesDone
  if (pages.length === 0) {
    const plan = await planWikiPages(job, apiBase)
    pages = plan.titles
    kinds = plan.kinds
    pagesDone = 0
    await prisma.loreImportJob.update({
      where: { id: job.id },
      data: {
        plannedPages: pages,
        pageKinds: kinds,
        essentialPages: Object.keys(kinds).length,
        pagesFound: pages.length,
        // #243: the count BEFORE the WIKI_MAX_PAGES cut, so the admin UI can
        // say how many were left behind.
        pagesAvailable: plan.available,
        pagesSkipped: plan.skipped,
        pagesDone: 0,
      },
    })
  }

  const awaitingReseed = job.autoReseedOnComplete && !job.reseedStartedAt

  while (pagesDone < pages.length) {
    if (Date.now() >= deadlineMs) return { status: 'more', pagesDone }

    const batch = pages.slice(pagesDone, pagesDone + WIKI_EXTRACT_BATCH_SIZE)
    const extracts = await fetchExtracts(apiBase, batch)
    const chunks = batch.flatMap(title =>
      chunkText(extracts.get(title) ?? '', title).map((c, i) => ({
        ...c, sourceUrl: pageUrl(apiBase, title),
        tags: Object.hasOwn(kinds, title) ? [kinds[title], ...(i === 0 ? [LEAD_TAG] : [])] : [],
      }))
    )
    await storeLoreChunks(job.campaignId, job.id, chunks)

    pagesDone += batch.length
    await prisma.loreImportJob.update({
      where: { id: job.id },
      data: {
        pagesDone,
        // Counted, not incremented: a run killed mid-batch has stored rows
        // it never got to report.
        entriesCreated: await prisma.loreEntry.count({ where: { jobId: job.id } }),
      },
    })

    if (awaitingReseed && pagesDone >= WIKI_PAGES_BEFORE_RESEED && pagesDone < pages.length) {
      return { status: 'more', pagesDone }
    }
  }
  return { status: 'done' }
}

/** Choose which pages this import brings in: the essentials, then the rest
 *  by how much of the wiki leads to them. */
async function planWikiPages(
  job: LoreImportJob,
  apiBase: string
): Promise<{ titles: string[]; kinds: Record<string, LoreKind>; available: number; skipped: number }> {
  const { includeCategories, excludeCategories } = job
  let candidates = includeCategories.length > 0
    ? await listPagesInCategories(apiBase, includeCategories, excludeCategories, WIKI_CANDIDATE_CEILING)
    : await listAllPages(apiBase, WIKI_CANDIDATE_CEILING)
  if (candidates.length === 0) {
    throw new Error(includeCategories.length > 0 ? 'No pages found in those categories' : 'No pages found on that wiki')
  }

  // Best-effort per category: one lookup failing doesn't block the others
  // or the import as a whole.
  const excludedTitles = new Set<string>()
  for (const category of excludeCategories) {
    try {
      for (const title of await fetchCategoryMembers(apiBase, category)) excludedTitles.add(title)
    } catch (err) {
      console.error(`Failed to resolve excluded category "${category}" — its pages will still be crawled:`, err)
    }
  }
  candidates = candidates.filter(p => !excludedTitles.has(p.title))

  const owned = await ownedWikiPages(job.campaignId)
  const fresh = candidates.filter(p => !owned.has(wikiPageKey(pageUrl(apiBase, p.title)) ?? ''))

  const plan = await planEssentials(apiBase, candidates, excludeCategories, WIKI_PAGES_BEFORE_RESEED)
  // Pages from before imports were sorted: mark the essential ones in place.
  const isOwned = (title: string) => owned.has(wikiPageKey(pageUrl(apiBase, title)) ?? '')
  const [held, wanted] = [plan.order.filter(isOwned), plan.order.filter(t => !isOwned(t))]
  await markEssentials(job.campaignId, held.filter(t => Object.hasOwn(plan.kinds, t)).map(title => ({
    title, kind: plan.kinds[title], sourceUrl: owned.get(wikiPageKey(pageUrl(apiBase, title))!)!,
  })))
  return {
    titles: wanted.slice(0, WIKI_MAX_PAGES),
    kinds: Object.fromEntries(Object.entries(plan.kinds).filter(([title]) => !isOwned(title))),
    available: fresh.length,
    skipped: candidates.length - fresh.length,
  }
}

/** Tag pages already held the way a new import would have. */
async function markEssentials(campaignId: string, pages: Array<{ title: string; kind: LoreKind; sourceUrl: string }>): Promise<void> {
  for (const kind of new Set(pages.map(p => p.kind))) {
    const ofKind = pages.filter(p => p.kind === kind)
    const where = { campaignId, sourceUrl: { in: ofKind.map(p => p.sourceUrl) } }
    await prisma.loreEntry.updateMany({
      where: { ...where, tags: { isEmpty: true }, title: { in: ofKind.flatMap(p => [p.title, `${p.title} (part 1)`]) } },
      data: { tags: [kind, LEAD_TAG] },
    })
    await prisma.loreEntry.updateMany({ where: { ...where, tags: { isEmpty: true } }, data: { tags: [kind] } })
  }
}

/** Pages this campaign already holds, from any earlier import, and where each is filed. */
async function ownedWikiPages(campaignId: string): Promise<Map<string, string>> {
  const rows = await prisma.loreEntry.findMany({
    where: { campaignId, sourceUrl: { not: null } },
    select: { sourceUrl: true },
    distinct: ['sourceUrl'],
  })
  return new Map(rows.flatMap(r => {
    const key = wikiPageKey(r.sourceUrl!)
    return key ? [[key, r.sourceUrl!] as const] : []
  }))
}

/** Host + title, so the same page matches however its URL was written. */
function wikiPageKey(url: string): string | null {
  const title = pageTitleFromUrl(url)
  if (!title) return null
  try {
    return `${new URL(url).host}|${title}`
  } catch {
    return null
  }
}

function pageUrl(wikiBaseUrl: string, title: string): string {
  try {
    return new URL(`/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, wikiBaseUrl).toString()
  } catch {
    return wikiBaseUrl
  }
}

// One batched embedding call per group instead of one call per chunk.
// Live timing against a real wiki (harrypotter.fandom.com) found this
// loop's old one-chunk-at-a-time embed calls were the dominant cost of a
// wiki import — hundreds of sequential round-trips, well past the
// MediaWiki API calls around it, which are already batched. Matches
// WIKI_EXTRACT_BATCH_SIZE's existing group size for consistency.
const EMBED_BATCH_SIZE = 20

function chunkContentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * Embed and insert each chunk as its own LoreEntry row, resuming for free
 * on a retried job instead of re-embedding and re-inserting chunks it
 * already stored. Each chunk's contentHash is checked against what this
 * SAME job (not the whole campaign — see LoreEntry.contentHash's own doc
 * comment) already has BEFORE it's sent to the embedding API at all, so a
 * job that restarts from page 0 after a mid-crawl failure skips both the
 * embedding cost and the write for everything already done, not just the
 * write. The @@unique([jobId, contentHash]) constraint (ON CONFLICT DO
 * NOTHING below) is a defensive backstop against a race between two
 * concurrent workers on the same job, not the primary de-dup mechanism.
 *
 * Uses raw SQL for the vector column (Prisma has no native vector type —
 * see memoryCreation.ts for the same pattern). A batch failing to embed
 * degrades to one-at-a-time for just that batch rather than losing every
 * chunk in it; a chunk that still fails there is logged and skipped — so
 * a flaky embedding call on page 80 of 150 doesn't lose everything
 * already imported.
 */
async function storeLoreChunks(
  campaignId: string,
  jobId: string,
  chunks: (TextChunk & { sourceUrl?: string; tags?: string[] })[]
): Promise<number> {
  if (chunks.length === 0) return 0
  let stored = 0
  let saved = 0

  const withHash = chunks.map(chunk => ({ chunk, hash: chunkContentHash(chunk.content) }))
  const existing = await prisma.loreEntry.findMany({
    where: { jobId, contentHash: { in: withHash.map(c => c.hash) } },
    select: { contentHash: true },
  })
  const alreadyStored = new Set(existing.map(e => e.contentHash))
  const toStore = withHash.filter(c => !alreadyStored.has(c.hash))
  const skipped = withHash.length - toStore.length
  if (skipped > 0) {
    console.log(`⏭️  Skipping ${skipped} already-stored chunk(s) for job ${jobId} (resumed)`)
  }

  for (let i = 0; i < toStore.length; i += EMBED_BATCH_SIZE) {
    const batch = toStore.slice(i, i + EMBED_BATCH_SIZE)
    let vectors: (string | null)[]
    try {
      vectors = await embedBatchWithCostTracking(campaignId, batch.map(c => c.chunk.content), 'lore_import_embedding')
    } catch (error) {
      console.error(`Batch embed failed for ${batch.length} lore chunk(s) — falling back to one-at-a-time:`, error)
      vectors = await Promise.all(
        batch.map(async ({ chunk }) => {
          try {
            return await embedWithCostTracking(campaignId, chunk.content, 'lore_import_embedding')
          } catch (chunkError) {
            console.error(`Failed to embed lore chunk "${chunk.title}":`, chunkError)
            return null
          }
        })
      )
    }

    await Promise.all(batch.map(async ({ chunk, hash }, j) => {
      const embeddingString = vectors[j]
      if (!embeddingString) return
      try {
        const inserted = await prisma.$executeRaw`
          INSERT INTO lore_entries (
            id, "campaignId", "jobId", title, "sourceUrl", content, embedding, tags, "contentHash", "createdAt"
          ) VALUES (
            gen_random_uuid(),
            ${campaignId},
            ${jobId},
            ${chunk.title},
            ${chunk.sourceUrl ?? null},
            ${chunk.content},
            ${embeddingString}::vector,
            ${chunk.tags ?? []}::text[],
            ${hash},
            NOW()
          )
          ON CONFLICT ("jobId", "contentHash") DO NOTHING
        `
        saved++
        if (inserted > 0) stored++
      } catch (error) {
        console.error(`Failed to store lore chunk "${chunk.title}":`, error)
      }
    }))
  }

  // Every single one failing is an outage (or an empty provider balance),
  // not a flaky call. Finishing anyway would report an import that holds nothing.
  if (toStore.length > 0 && saved === 0) {
    throw new Error('Could not index any of the imported text')
  }
  return stored
}
