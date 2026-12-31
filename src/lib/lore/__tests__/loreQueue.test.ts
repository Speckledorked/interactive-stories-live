// src/lib/lore/__tests__/loreQueue.test.ts
// Mirrors resolutionQueue.test.ts: atomic claim semantics, retry
// bookkeeping, retry-clears-partial-entries, and pure stale-job recovery.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    loreImportJob: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn(),
    },
    loreEntry: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    reseedJob: {
      create: vi.fn().mockResolvedValue({ id: 'reseed1' }),
    },
  },
}))
vi.mock('../loreImportService', () => ({
  runLoreImport: vi.fn(),
}))
vi.mock('../reseedWorld', () => ({
  clearPendingWorldSeed: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/game/worldIdentity', () => ({ settleAfterImport: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../reseedQueue', () => ({
  kickReseedJob: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/game/resolutionQueue', () => ({
  internalJobSecret: vi.fn().mockReturnValue('test-secret'),
}))

import { prisma } from '@/lib/prisma'
import { runLoreImport } from '../loreImportService'
import { clearPendingWorldSeed } from '../reseedWorld'
import { kickReseedJob } from '../reseedQueue'
import {
  processLoreImportJob,
  classifyStaleLoreJob,
  kickLoreImportJob,
  MAX_ATTEMPTS,
  RUNNING_STALE_MS,
  PENDING_STALE_MS,
} from '../loreQueue'

const db = prisma as any

beforeEach(() => {
  vi.clearAllMocks()
  ;(runLoreImport as any).mockReset().mockResolvedValue({ status: 'done' })
  db.reseedJob.create.mockReset().mockResolvedValue({ id: 'reseed1' })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
})

describe('kickLoreImportJob (#120 fix backported)', () => {
  it('falls back to inline processing when the worker route responds fast but non-OK', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }))
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1,
    })

    await kickLoreImportJob('job1')

    expect(db.loreImportJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'job1', status: 'PENDING' } })
    )
  })

  it('does not fall back to inline processing on an OK response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }))
    await kickLoreImportJob('job1')
    expect(db.loreImportJob.updateMany).not.toHaveBeenCalled()
  })
})

describe('processLoreImportJob', () => {
  it('skips when the claim is lost (already RUNNING elsewhere)', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 0 })
    const result = await processLoreImportJob('job1')
    expect(result.status).toBe('skipped')
    expect(runLoreImport).not.toHaveBeenCalled()
  })

  it('runs the import and completes on success', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1,
    })

    const result = await processLoreImportJob('job1')

    expect(runLoreImport).toHaveBeenCalled()
    expect(db.loreImportJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) })
    )
    expect(result.status).toBe('completed')
  })

  it('does not auto-reseed when autoReseedOnComplete is false', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1, autoReseedOnComplete: false,
    })
    await processLoreImportJob('job1')
    expect(db.reseedJob.create).not.toHaveBeenCalled()
    expect(kickReseedJob).not.toHaveBeenCalled()
    expect(clearPendingWorldSeed).not.toHaveBeenCalled()
  })

  it('creates and kicks a play-lock-releasing ReseedJob when autoReseedOnComplete is true', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1, autoReseedOnComplete: true,
    })

    await processLoreImportJob('job1')

    expect(db.reseedJob.create).toHaveBeenCalledWith({
      data: { campaignId: 'camp1', releasesPlayLock: true },
    })
    expect(kickReseedJob).toHaveBeenCalledWith('reseed1')
    // The ReseedJob itself owns releasing the lock now, not this path.
    expect(clearPendingWorldSeed).not.toHaveBeenCalled()
  })

  it('releases the play lock directly if starting the ReseedJob itself throws', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1, autoReseedOnComplete: true,
    })
    db.reseedJob.create.mockRejectedValue(new Error('db unavailable'))

    await processLoreImportJob('job1')

    expect(clearPendingWorldSeed).toHaveBeenCalledWith('camp1')
  })

  it('does not clear prior entries on a first attempt', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'PASTE', attempts: 1,
    })
    await processLoreImportJob('job1')
    expect(db.loreEntry.deleteMany).not.toHaveBeenCalled()
  })

  it('clears previously stored entries before a retry attempt', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'WIKI', attempts: 2,
    })
    await processLoreImportJob('job1')
    expect(db.loreEntry.deleteMany).toHaveBeenCalledWith({ where: { jobId: 'job1' } })
  })

  it('returns the job to PENDING on failure while attempts remain', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'URL', attempts: 1,
    })
    ;(runLoreImport as any).mockRejectedValue(new Error('fetch failed'))

    const result = await processLoreImportJob('job1')

    expect(result.status).toBe('retry_scheduled')
    expect(db.loreImportJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PENDING', lastError: 'fetch failed' }) })
    )
  })

  it('fails terminally once attempts are exhausted', async () => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'URL', attempts: MAX_ATTEMPTS,
    })
    ;(runLoreImport as any).mockRejectedValue(new Error('still broken'))

    const result = await processLoreImportJob('job1')

    expect(result.status).toBe('failed')
    expect(db.loreImportJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    )
  })
})

describe('a wiki crawl that needs more than one run', () => {
  const crawl = (overrides: any = {}) => {
    db.loreImportJob.updateMany.mockResolvedValue({ count: 1 })
    db.loreImportJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sourceType: 'WIKI', attempts: 1,
      plannedPages: ['A'], autoReseedOnComplete: false, reseedStartedAt: null, ...overrides,
    })
  }

  it('hands the rest to a fresh worker with a clean retry count', async () => {
    crawl()
    ;(runLoreImport as any).mockResolvedValue({ status: 'more', pagesDone: 600 })
    expect((await processLoreImportJob('job1')).status).toBe('continued')
    expect(db.loreImportJob.update).toHaveBeenCalledWith({
      where: { id: 'job1' }, data: { status: 'PENDING', attempts: 0, lastError: null },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps what was imported when it retries', async () => {
    crawl({ attempts: 2 })
    await processLoreImportJob('job1')
    expect(db.loreEntry.deleteMany).not.toHaveBeenCalled()
  })

  it('seeds the world partway, then never again', async () => {
    crawl({ autoReseedOnComplete: true })
    ;(runLoreImport as any).mockResolvedValue({ status: 'more', pagesDone: 400 })
    await processLoreImportJob('job1')
    expect(kickReseedJob).toHaveBeenCalledTimes(1)
    expect(db.loreImportJob.update).toHaveBeenCalledWith({
      where: { id: 'job1' }, data: { reseedStartedAt: expect.any(Date) },
    })

    crawl({ autoReseedOnComplete: true, reseedStartedAt: new Date() })
    ;(runLoreImport as any).mockResolvedValue({ status: 'done' })
    await processLoreImportJob('job1')
    expect(kickReseedJob).toHaveBeenCalledTimes(1)
  })

  it('leaves the play lock to the seeding job if the crawl fails later', async () => {
    crawl({ autoReseedOnComplete: true, reseedStartedAt: new Date(), attempts: MAX_ATTEMPTS })
    ;(runLoreImport as any).mockRejectedValue(new Error('wiki gone'))
    await processLoreImportJob('job1')
    expect(clearPendingWorldSeed).not.toHaveBeenCalled()
  })
})

describe('classifyStaleLoreJob (pure recovery decisions)', () => {
  const now = 1_000_000_000
  const job = (overrides: any) => ({
    id: 'j', status: 'PENDING', attempts: 1,
    updatedAt: new Date(now), startedAt: null, ...overrides,
  })

  it('waits on fresh jobs', () => {
    expect(classifyStaleLoreJob(job({}), now)).toBe('wait')
    expect(
      classifyStaleLoreJob(job({ status: 'RUNNING', startedAt: new Date(now - 1000) }), now)
    ).toBe('wait')
  })

  it('re-kicks a PENDING job whose kick was lost', () => {
    expect(
      classifyStaleLoreJob(job({ updatedAt: new Date(now - PENDING_STALE_MS - 1) }), now)
    ).toBe('kick')
  })

  it('resets a crashed RUNNING job while attempts remain', () => {
    expect(
      classifyStaleLoreJob(
        job({ status: 'RUNNING', startedAt: new Date(now - RUNNING_STALE_MS - 1), attempts: 1 }),
        now
      )
    ).toBe('reset_and_kick')
  })

  it('abandons a stale RUNNING job out of attempts', () => {
    expect(
      classifyStaleLoreJob(
        job({ status: 'RUNNING', startedAt: new Date(now - RUNNING_STALE_MS - 1), attempts: MAX_ATTEMPTS }),
        now
      )
    ).toBe('fail')
  })
})
