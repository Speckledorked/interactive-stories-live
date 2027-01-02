// src/lib/lore/__tests__/loreImportService.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('node:dns/promises', () => ({
  default: { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) },
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    loreImportJob: { update: vi.fn().mockResolvedValue(undefined) },
    loreEntry: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(7) },
    // Real inserts return the affected-row count; default to "a new row
    // was actually inserted" so every existing test's stored-count math
    // stays correct without each one needing to know about this.
    $executeRaw: vi.fn().mockResolvedValue(1),
  },
}))

vi.mock('@/lib/ai/embeddingService', () => ({
  embedBatchWithCostTracking: vi.fn(async (_campaignId: string, texts: string[]) =>
    texts.map((_, i) => `[batch-vec-${i}]`)
  ),
  embedWithCostTracking: vi.fn(async () => '[single-vec]'),
}))

vi.mock('../mediaWikiClient', () => ({
  detectApiBase: vi.fn(),
  listAllPages: vi.fn(),
  listPagesInCategories: vi.fn(),
  fetchCategoryMembers: vi.fn(),
  fetchMostLinked: vi.fn(async () => new Map()),
  fetchFrontPageLinks: vi.fn(async () => new Set()),
  listCategories: vi.fn(async () => []),
  fetchExtracts: vi.fn(),
  fetchPageViaParse: vi.fn(),
  pageTitleFromUrl: vi.fn((url: string) => decodeURIComponent(url.split('/wiki/')[1] ?? '').replace(/_/g, ' ') || null),
}))

import { prisma } from '@/lib/prisma'
import { embedBatchWithCostTracking, embedWithCostTracking } from '@/lib/ai/embeddingService'
import { detectApiBase, listAllPages, listCategories, listPagesInCategories, fetchCategoryMembers, fetchExtracts, fetchPageViaParse, pageTitleFromUrl } from '../mediaWikiClient'
import { runLoreImport } from '../loreImportService'
import { WIKI_MAX_PAGES, WIKI_PAGES_BEFORE_RESEED } from '../limits'

function makeJob(overrides: Partial<any> = {}) {
  return {
    id: 'job-1',
    campaignId: 'campaign-1',
    sourceType: 'PASTE',
    sourceUrl: null,
    sourceTitle: null,
    rawText: null,
    status: 'RUNNING',
    attempts: 1,
    lastError: null,
    includeCategories: [],
    excludeCategories: [],
    plannedPages: [],
    autoReseedOnComplete: false,
    reseedStartedAt: null,
    pagesFound: 0,
    pagesDone: 0,
    entriesCreated: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    startedAt: new Date(),
    finishedAt: null,
    ...overrides,
  }
}

describe('runLoreImport', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('PASTE', () => {
    it('chunks and stores the pasted text, updating job progress', async () => {
      const job = makeJob({ sourceType: 'PASTE', rawText: 'A short piece of lore.', sourceTitle: 'My Lore' })
      await runLoreImport(job as any)

      expect(embedBatchWithCostTracking).toHaveBeenCalledWith('campaign-1', ['A short piece of lore.'], 'lore_import_embedding')
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { pagesFound: 1 },
      })
      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { pagesDone: 1, entriesCreated: { increment: 1 } },
      })
    })

    it('embeds every chunk of a longer paste in ONE batched call, not one call per chunk', async () => {
      // Comfortably over textChunker's paragraph-split threshold so this
      // produces multiple chunks — the real behavior this guards against
      // regressing to is a call per chunk, which live timing found was
      // the actual bottleneck in a wiki crawl.
      const longText = Array.from({ length: 5 }, (_, i) => `Paragraph ${i}. `.repeat(200)).join('\n\n')
      const job = makeJob({ sourceType: 'PASTE', rawText: longText, sourceTitle: 'Long Lore' })

      await runLoreImport(job as any)

      expect(embedBatchWithCostTracking).toHaveBeenCalledTimes(1)
      const [, texts] = vi.mocked(embedBatchWithCostTracking).mock.calls[0]
      expect(texts.length).toBeGreaterThan(1)
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(texts.length)
    })

    it('falls back to embedding one chunk at a time if the batched embed call itself fails', async () => {
      const longText = Array.from({ length: 5 }, (_, i) => `Paragraph ${i}. `.repeat(200)).join('\n\n')
      const job = makeJob({ sourceType: 'PASTE', rawText: longText, sourceTitle: 'Long Lore' })
      vi.mocked(embedBatchWithCostTracking).mockRejectedValueOnce(new Error('batch embed API down'))

      await expect(runLoreImport(job as any)).resolves.toEqual({ status: 'done' })

      // Every chunk still got embedded (via the one-at-a-time fallback)
      // and stored — a batch-level failure degrades gracefully rather
      // than losing every chunk in that batch.
      expect(embedWithCostTracking).toHaveBeenCalled()
      const storedCount = vi.mocked(prisma.$executeRaw).mock.calls.length
      expect(storedCount).toBeGreaterThan(1)
    })

    it('throws when there is no text', async () => {
      const job = makeJob({ sourceType: 'PASTE', rawText: '' })
      await expect(runLoreImport(job as any)).rejects.toThrow('No text to import')
    })
  })

  describe('URL', () => {
    it('fetches, extracts, chunks, and stores a single page', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => '<html><body><h1>Essence Magic</h1><p>Lore about essence.</p></body></html>',
      })
      vi.stubGlobal('fetch', fetchSpy)

      const job = makeJob({ sourceType: 'URL', sourceUrl: 'https://example.com/lore' })
      await runLoreImport(job as any)

      expect(fetchSpy).toHaveBeenCalledWith('https://example.com/lore', expect.any(Object))
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { pagesDone: 1, entriesCreated: { increment: 1 } },
      })
    })

    it('throws on a failed fetch', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
      const job = makeJob({ sourceType: 'URL', sourceUrl: 'https://example.com/missing' })
      await expect(runLoreImport(job as any)).rejects.toThrow('Failed to fetch')
    })

    it('upgrades a stored http lore URL to https before fetching', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => '<html><body><p>Lore</p></body></html>',
      })
      vi.stubGlobal('fetch', fetchSpy)
      vi.mocked(detectApiBase).mockResolvedValue(null)
      await runLoreImport(makeJob({ sourceType: 'URL', sourceUrl: 'http://example.com/lore' }) as any)
      expect(fetchSpy).toHaveBeenCalledWith('https://example.com/lore', expect.any(Object))
      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { sourceUrl: 'https://example.com/lore' },
      })
    })

    it('fails clearly when the https upgrade of a stored http URL does not work', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }))
      vi.mocked(detectApiBase).mockResolvedValue(null)
      await expect(runLoreImport(makeJob({ sourceType: 'URL', sourceUrl: 'http://example.com/lore' }) as any))
        .rejects.toThrow('Failed to fetch https://example.com/lore: 502')
    })

    it('refuses to fetch a private lore URL', async () => {
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      await expect(runLoreImport(makeJob({ sourceType: 'URL', sourceUrl: 'https://127.0.0.1/lore' }) as any))
        .rejects.toThrow(/public address/)
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('prefers the MediaWiki API when the URL points at a wiki page, never touching raw fetch', async () => {
      // Confirmed live: Fandom's Cloudflare protection 403s a direct page
      // fetch regardless of User-Agent, while api.php stays open — this is
      // the fix for that.
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      vi.mocked(detectApiBase).mockResolvedValue('https://example.fandom.com/api.php')
      vi.mocked(pageTitleFromUrl).mockReturnValueOnce('Category:Characters')
      vi.mocked(fetchPageViaParse).mockResolvedValue('Full page text from the wiki API.')

      const job = makeJob({ sourceType: 'URL', sourceUrl: 'https://example.fandom.com/wiki/Category:Characters' })
      await runLoreImport(job as any)

      expect(fetchPageViaParse).toHaveBeenCalledWith('https://example.fandom.com/api.php', 'Category:Characters')
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
    })

    it('falls back to raw fetch when the API path resolves but returns no content', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => '<html><body><h1>Fallback</h1><p>Fetched directly.</p></body></html>',
      })
      vi.stubGlobal('fetch', fetchSpy)
      vi.mocked(detectApiBase).mockResolvedValue('https://example.fandom.com/api.php')
      vi.mocked(pageTitleFromUrl).mockReturnValueOnce('Some Page')
      vi.mocked(fetchPageViaParse).mockResolvedValue(null)

      const job = makeJob({ sourceType: 'URL', sourceUrl: 'https://example.fandom.com/wiki/Some_Page' })
      await runLoreImport(job as any)

      expect(fetchSpy).toHaveBeenCalledWith('https://example.fandom.com/wiki/Some_Page', expect.any(Object))
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
    })

    it('falls back to raw fetch when the URL is not a MediaWiki site at all', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => '<html><body><h1>A Blog Post</h1><p>Not a wiki.</p></body></html>',
      })
      vi.stubGlobal('fetch', fetchSpy)
      vi.mocked(detectApiBase).mockResolvedValue(null)

      const job = makeJob({ sourceType: 'URL', sourceUrl: 'https://example.com/blog-post' })
      await runLoreImport(job as any)

      expect(fetchPageViaParse).not.toHaveBeenCalled()
      expect(fetchSpy).toHaveBeenCalledWith('https://example.com/blog-post', expect.any(Object))
    })
  })

  describe('WIKI', () => {
    const API = 'https://example.fandom.com/api.php'
    const wikiJob = (overrides: Partial<any> = {}) =>
      makeJob({ sourceType: 'WIKI', sourceUrl: 'https://example.fandom.com/wiki/Main_Page', ...overrides }) as any
    const pages = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Page ${i}`, length: n - i }))
    const updates = () => vi.mocked(prisma.loreImportJob.update).mock.calls.map(c => c[0].data as any)
    const fetched = () => vi.mocked(fetchExtracts).mock.calls.flatMap(c => c[1])

    beforeEach(() => {
      vi.mocked(detectApiBase).mockResolvedValue(API)
      vi.mocked(fetchExtracts).mockImplementation(async (_api, titles) => new Map(titles.map(t => [t, `Lore of ${t}.`])))
      vi.mocked(prisma.loreEntry.findMany).mockResolvedValue([])
    })

    it('brings in the essentials first and marks what they are', async () => {
      vi.mocked(listAllPages).mockResolvedValue([{ title: 'Chapter Notes', length: 9000 }, { title: 'Winterfell', length: 50 }])
      vi.mocked(listCategories).mockResolvedValueOnce([{ title: 'Locations', pageCount: 1 }])
      vi.mocked(listPagesInCategories).mockResolvedValueOnce([{ title: 'Winterfell', length: 50 }])
      await runLoreImport(wikiJob())
      expect(updates()[0]).toMatchObject({ plannedPages: ['Winterfell', 'Chapter Notes'], pageKinds: { Winterfell: 'place' }, essentialPages: 1 })
      expect(vi.mocked(prisma.$executeRaw).mock.calls.map((c) => c[7])).toEqual([['place', 'lead'], []])
    })

    it('falls back to the longest pages first, and records progress', async () => {
      vi.mocked(listAllPages).mockResolvedValue([{ title: 'Stub', length: 5 }, { title: 'The Real Lore', length: 9000 }])
      expect(await runLoreImport(wikiJob())).toEqual({ status: 'done' })

      expect(updates()[0]).toMatchObject({ plannedPages: ['The Real Lore', 'Stub'], pagesFound: 2, pagesAvailable: 2, pagesSkipped: 0 })
      expect(updates()[1]).toEqual({ pagesDone: 2, entriesCreated: 7 })
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(2)
    })

    it('embeds a batch of pages together, not one call per page', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(20))
      await runLoreImport(wikiJob())
      expect(embedBatchWithCostTracking).toHaveBeenCalledTimes(1)
    })

    it('caps the import and says how many pages there were', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(WIKI_MAX_PAGES + 50))
      await runLoreImport(wikiJob(), 0)
      expect(updates()[0]).toMatchObject({ pagesFound: WIKI_MAX_PAGES, pagesAvailable: WIKI_MAX_PAGES + 50 })
    })

    it('stops at the deadline and asks for another run', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(30))
      expect(await runLoreImport(wikiJob(), 0)).toEqual({ status: 'more', pagesDone: 0 })
      expect(fetchExtracts).not.toHaveBeenCalled()
    })

    it('resumes from the saved list without choosing pages again', async () => {
      const plannedPages = pages(30).map(p => p.title)
      await runLoreImport(wikiJob({ plannedPages, pagesDone: 20 }))
      expect(listAllPages).not.toHaveBeenCalled()
      expect(fetched()).toEqual(plannedPages.slice(20))
      expect(updates()).toEqual([{ pagesDone: 30, entriesCreated: 7 }])
    })

    it('pauses a creation-time import so the world can be seeded, but only once', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(WIKI_PAGES_BEFORE_RESEED + 40))
      expect(await runLoreImport(wikiJob({ autoReseedOnComplete: true })))
        .toEqual({ status: 'more', pagesDone: WIKI_PAGES_BEFORE_RESEED })
      expect(await runLoreImport(wikiJob({ autoReseedOnComplete: true, reseedStartedAt: new Date() })))
        .toEqual({ status: 'done' })
    })

    it('skips pages the campaign already has', async () => {
      vi.mocked(listAllPages).mockResolvedValue([{ title: 'Old Town', length: 9 }, { title: 'New Town', length: 5 }])
      vi.mocked(prisma.loreEntry.findMany).mockResolvedValueOnce([
        { sourceUrl: 'https://example.fandom.com/wiki/Old_Town' },
        { sourceUrl: 'https://other.fandom.com/wiki/New_Town' },
      ] as any)
      await runLoreImport(wikiJob())
      expect(updates()[0]).toMatchObject({ plannedPages: ['New Town'], pagesAvailable: 1, pagesSkipped: 1 })
    })

    it('finishes cleanly when there is nothing new', async () => {
      vi.mocked(listAllPages).mockResolvedValue([{ title: 'Old Town', length: 9 }])
      vi.mocked(prisma.loreEntry.findMany).mockResolvedValueOnce([{ sourceUrl: 'https://example.fandom.com/wiki/Old_Town' }] as any)
      expect(await runLoreImport(wikiJob())).toEqual({ status: 'done' })
      expect(updates()[0]).toMatchObject({ pagesFound: 0, pagesSkipped: 1 })
    })

    it('draws only from included categories when any are chosen', async () => {
      vi.mocked(listPagesInCategories).mockResolvedValue([{ title: 'Greenstone', length: 5 }])
      await runLoreImport(wikiJob({ includeCategories: ['Locations'], excludeCategories: ['Episodes'] }))
      expect(listPagesInCategories).toHaveBeenCalledWith(API, ['Locations'], ['Episodes'], expect.any(Number))
      expect(listAllPages).not.toHaveBeenCalled()
      expect(fetched()).toEqual(['Greenstone'])
    })

    it('leaves out pages in every excluded category', async () => {
      vi.mocked(listAllPages).mockResolvedValue(['Jason Asano', 'Team Biscuit', 'Essence Magic'].map(title => ({ title, length: 1 })))
      vi.mocked(fetchCategoryMembers).mockImplementation(async (_api, c) => c === 'Characters' ? ['Jason Asano'] : ['Team Biscuit'])
      await runLoreImport(wikiJob({ excludeCategories: ['Characters', 'Teams'] }))
      expect(fetched()).toEqual(['Essence Magic'])
    })

    it('still imports when an excluded category cannot be looked up', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(1))
      vi.mocked(fetchCategoryMembers).mockRejectedValueOnce(new Error('down'))
      expect(await runLoreImport(wikiJob({ excludeCategories: ['Characters'] }))).toEqual({ status: 'done' })
    })

    it('does not move past a batch it could not index', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(1))
      vi.mocked(embedBatchWithCostTracking).mockRejectedValueOnce(new Error('out of credit'))
      vi.mocked(embedWithCostTracking).mockRejectedValueOnce(new Error('out of credit'))
      await expect(runLoreImport(wikiJob())).rejects.toThrow('Could not index')
      expect(updates().some(d => d.pagesDone === 1)).toBe(false)
    })

    it('skips pages with no text without failing', async () => {
      vi.mocked(listAllPages).mockResolvedValue(pages(1))
      vi.mocked(fetchExtracts).mockResolvedValueOnce(new Map())
      expect(await runLoreImport(wikiJob())).toEqual({ status: 'done' })
      expect(prisma.$executeRaw).not.toHaveBeenCalled()
    })

    it('throws when the site is not a wiki, or has no pages', async () => {
      vi.mocked(listAllPages).mockResolvedValue([])
      await expect(runLoreImport(wikiJob())).rejects.toThrow('No pages found')
      vi.mocked(detectApiBase).mockResolvedValueOnce(null)
      await expect(runLoreImport(wikiJob())).rejects.toThrow('does not look like a MediaWiki')
    })
  })

  it('throws for an unknown source type', async () => {
    const job = makeJob({ sourceType: 'BOGUS' })
    await expect(runLoreImport(job as any)).rejects.toThrow('Unknown lore source type')
  })

  describe('idempotent resume', () => {
    it('skips embedding and storing a chunk whose contentHash this job already has', async () => {
      // Real sha256 of 'A short piece of lore.' — the same hash
      // storeLoreChunks itself computes, standing in for "this exact
      // chunk was already stored by an earlier attempt at this job".
      const { createHash } = await import('crypto')
      const hash = createHash('sha256').update('A short piece of lore.').digest('hex')
      vi.mocked(prisma.loreEntry.findMany).mockResolvedValueOnce([{ contentHash: hash } as any])

      const job = makeJob({ sourceType: 'PASTE', rawText: 'A short piece of lore.', sourceTitle: 'My Lore' })
      await runLoreImport(job as any)

      expect(embedBatchWithCostTracking).not.toHaveBeenCalled()
      expect(prisma.$executeRaw).not.toHaveBeenCalled()
      // Nothing new was actually stored on this resumed run.
      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { pagesDone: 1, entriesCreated: { increment: 0 } },
      })
    })

    it('does not skip a chunk whose hash only matches a DIFFERENT job', async () => {
      // findMany is called scoped to this job's id — a hash stored under
      // a different job must never suppress a genuinely new import.
      vi.mocked(prisma.loreEntry.findMany).mockResolvedValueOnce([])

      const job = makeJob({ sourceType: 'PASTE', rawText: 'Fresh content for this job.', sourceTitle: 'My Lore' })
      await runLoreImport(job as any)

      expect(prisma.loreEntry.findMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', contentHash: { in: [expect.any(String)] } },
        select: { contentHash: true },
      })
      expect(embedBatchWithCostTracking).toHaveBeenCalled()
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
    })

    it('does not increment entriesCreated for a row a concurrent insert already wrote (ON CONFLICT DO NOTHING)', async () => {
      // Simulates the race the ON CONFLICT clause guards against: the
      // pre-check found nothing, but the actual INSERT still hits the
      // unique constraint and affects 0 rows.
      vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(0)

      const job = makeJob({ sourceType: 'PASTE', rawText: 'Racy content.', sourceTitle: 'My Lore' })
      await runLoreImport(job as any)

      expect(prisma.loreImportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { pagesDone: 1, entriesCreated: { increment: 0 } },
      })
    })
  })
})
