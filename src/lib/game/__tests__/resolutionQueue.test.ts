// src/lib/game/__tests__/resolutionQueue.test.ts
// Async scene resolution: enqueue dedupe, atomic claim semantics, retry
// bookkeeping, and the pure stale-job recovery decisions.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    resolutionJob: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn(),
    },
    scene: { findMany: vi.fn().mockResolvedValue([]) },
  },
}))
const canResolveExchange = vi.hoisted(() => vi.fn())
vi.mock('../exchange-manager', () => ({ ExchangeManager: class { canResolveExchange = canResolveExchange } }))
vi.mock('../sceneResolver', () => ({
  resolveScene: vi.fn(),
  getCurrentScene: vi.fn(),
}))
vi.mock('../resolutionBilling', () => ({
  chargeForSceneResolution: vi.fn().mockResolvedValue({ ok: true }),
}))
vi.mock('../worldTurn', () => ({
  runWorldTurnIfDue: vi.fn().mockResolvedValue({ ran: false }),
}))

vi.mock('@/lib/ai/providerCredit', async (original) => ({
  ...(await original<object>()),
  outOfCredit: vi.fn().mockResolvedValue(false),
  creditLeft: vi.fn().mockResolvedValue(null),
}))
const trigger = vi.hoisted(() => vi.fn())
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => ({ trigger }) }))

import { OutOfCreditError, creditLeft, outOfCredit } from '@/lib/ai/providerCredit'
import { prisma } from '@/lib/prisma'
import { resolveScene } from '../sceneResolver'
import { runWorldTurnIfDue } from '../worldTurn'
import { chargeForSceneResolution } from '../resolutionBilling'
import {
  answerWaitingActions,
  enqueueSceneResolution,
  processResolutionJob,
  resumeSavedTurns,
  SAVED_TURN,
  classifyStaleJob,
  kickJob,
  MAX_ATTEMPTS,
  RUNNING_STALE_MS,
  PENDING_STALE_MS,
} from '../resolutionQueue'

const db = prisma as any

beforeEach(() => {
  vi.clearAllMocks()
  // kickJob's fetch: pretend delivery succeeds instantly.
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
})

describe('enqueueSceneResolution', () => {
  it('dedupes onto an existing live job', async () => {
    db.resolutionJob.findFirst.mockResolvedValue({ id: 'job1' })
    const result = await enqueueSceneResolution('camp1', 'scene1')
    expect(result).toEqual({ jobId: 'job1', deduped: true })
    expect(db.resolutionJob.create).not.toHaveBeenCalled()
  })

  it('creates and kicks a new job when none is live', async () => {
    db.resolutionJob.findFirst.mockResolvedValue(null)
    db.resolutionJob.create.mockResolvedValue({ id: 'job2' })
    const result = await enqueueSceneResolution('camp1', 'scene1')
    expect(result).toEqual({ jobId: 'job2', deduped: false })
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/internal/resolve-job'),
      expect.objectContaining({ method: 'POST' })
    )
  })
})

describe('answerWaitingActions', () => {
  const answered = async (last: { status: string } | null, everyoneActed = true) => {
    db.scene.findMany.mockResolvedValueOnce([{ id: 'scene1' }])
    db.resolutionJob.findFirst.mockResolvedValueOnce(last).mockResolvedValueOnce(null)
    db.resolutionJob.create.mockResolvedValue({ id: 'job2' })
    canResolveExchange.mockResolvedValue(everyoneActed)
    await answerWaitingActions('camp1')
    return db.resolutionJob.create.mock.calls.length === 1
  }

  it('queues a turn for an action sent while the last job was finishing', async () => {
    expect(await answered({ status: 'COMPLETED' })).toBe(true)
  })

  it('leaves a running, failed or half-submitted scene alone', async () => {
    expect(await answered({ status: 'RUNNING' })).toBe(false)
    expect(await answered({ status: 'FAILED' })).toBe(false)
    expect(await answered({ status: 'COMPLETED' }, false)).toBe(false)
  })

  it('runs when a job completes', async () => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({ id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: 1 })
    await processResolutionJob('job1')
    expect(db.scene.findMany).toHaveBeenCalled()
  })
})

describe('kickJob (#120)', () => {
  it('falls back to inline processing when the worker route responds fast but non-OK', async () => {
    // A response arriving before the delivery-timeout abort fires is
    // necessarily fast — the real pipeline takes far longer — so a
    // non-OK status here (e.g. a misconfigured internal secret returning
    // 403) means the job was never actually handed off.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }))
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: 1, force: false, ending: false,
    })

    await kickJob('job1')

    expect(db.resolutionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'job1', status: 'PENDING' } })
    )
  })

  it('does not fall back to inline processing on an OK response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }))

    await kickJob('job1')

    expect(db.resolutionJob.updateMany).not.toHaveBeenCalled()
  })
})

describe('processResolutionJob', () => {
  it('skips when the claim is lost (already RUNNING elsewhere)', async () => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 0 })
    const result = await processResolutionJob('job1')
    expect(result.status).toBe('skipped')
    expect(resolveScene).not.toHaveBeenCalled()
  })

  it('runs the pipeline and completes on success', async () => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: 1, force: false, ending: false,
    })

    const result = await processResolutionJob('job1')

    expect(resolveScene).toHaveBeenCalledWith('camp1', 'scene1', false, false)
    expect(runWorldTurnIfDue).toHaveBeenCalledWith('camp1')
    expect(db.resolutionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) })
    )
    expect(result.status).toBe('completed')
    expect(chargeForSceneResolution).toHaveBeenCalledTimes(1)
  })

  it('returns the job to PENDING on failure while attempts remain', async () => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: 1, force: false, ending: false,
    })
    ;(resolveScene as any).mockRejectedValue(new Error('AI timeout'))

    const result = await processResolutionJob('job1')

    expect(result.status).toBe('retry_scheduled')
    expect(db.resolutionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PENDING', lastError: 'AI timeout' }) })
    )
  })

  it('reverts a stranded claim to PENDING when reading the job back fails (#120)', async () => {
    // The atomic claim (PENDING -> RUNNING) already succeeded here; a
    // transient DB error reading the row back must not leave it stuck
    // RUNNING with no explanation for a full RUNNING_STALE_MS.
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockRejectedValue(new Error('connection reset'))

    const result = await processResolutionJob('job1')

    expect(result.status).toBe('retry_scheduled')
    expect(resolveScene).not.toHaveBeenCalled()
    expect(db.resolutionJob.update).toHaveBeenCalledWith({
      where: { id: 'job1' },
      data: { status: 'PENDING' },
    })
  })

  it('fails terminally once attempts are exhausted', async () => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: MAX_ATTEMPTS,
    })
    ;(resolveScene as any).mockRejectedValue(new Error('still broken'))

    const result = await processResolutionJob('job1')

    expect(result.status).toBe('failed')
    expect(db.resolutionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    )
  })
})

describe('classifyStaleJob (pure recovery decisions)', () => {
  const now = 1_000_000_000
  const job = (overrides: any) => ({
    id: 'j', status: 'PENDING', attempts: 1,
    updatedAt: new Date(now), startedAt: null, ...overrides,
  })

  it('waits on fresh jobs', () => {
    expect(classifyStaleJob(job({}), now)).toBe('wait')
    expect(
      classifyStaleJob(job({ status: 'RUNNING', startedAt: new Date(now - 1000) }), now)
    ).toBe('wait')
  })

  it('re-kicks a PENDING job whose kick was lost', () => {
    expect(
      classifyStaleJob(job({ updatedAt: new Date(now - PENDING_STALE_MS - 1) }), now)
    ).toBe('kick')
  })

  it('resets a crashed RUNNING job while attempts remain', () => {
    expect(
      classifyStaleJob(
        job({ status: 'RUNNING', startedAt: new Date(now - RUNNING_STALE_MS - 1), attempts: 1 }),
        now
      )
    ).toBe('reset_and_kick')
  })

  it('abandons a stale RUNNING job out of attempts', () => {
    expect(
      classifyStaleJob(
        job({ status: 'RUNNING', startedAt: new Date(now - RUNNING_STALE_MS - 1), attempts: MAX_ATTEMPTS }),
        now
      )
    ).toBe('fail')
  })
})

describe('turns saved while there is no credit', () => {
  const claimed = (job: object = {}) => {
    db.resolutionJob.updateMany.mockResolvedValue({ count: 1 })
    db.resolutionJob.findUnique.mockResolvedValue({
      id: 'job1', campaignId: 'camp1', sceneId: 'scene1', attempts: MAX_ATTEMPTS, lastError: null, ...job,
    })
  }
  const kept = { where: { id: 'job1' }, data: { status: 'PENDING', lastError: SAVED_TURN, attempts: { decrement: 1 } } }

  it('keeps the turn without trying, and tells the players once', async () => {
    ;(outOfCredit as any).mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    claimed()
    expect((await processResolutionJob('job1')).status).toBe('saved')
    claimed({ lastError: SAVED_TURN })
    await processResolutionJob('job1')
    expect(resolveScene).not.toHaveBeenCalled()
    expect(db.resolutionJob.update).toHaveBeenCalledWith(kept)
    expect(trigger).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveBeenCalledWith(expect.any(String), 'scene:turn-saved', { sceneId: 'scene1' })
  })

  it('keeps it even on its last attempt when the credit goes partway, charging nobody', async () => {
    claimed()
    ;(resolveScene as any).mockRejectedValueOnce(new OutOfCreditError())
    expect((await processResolutionJob('job1')).status).toBe('saved')
    expect(db.resolutionJob.update).toHaveBeenCalledWith(kept)
    expect(chargeForSceneResolution).not.toHaveBeenCalled()
  })

  it('sends every saved turn on its way once there is credit, and not before', async () => {
    db.resolutionJob.findMany.mockResolvedValue([{ id: 'job1' }, { id: 'job2' }])
    await resumeSavedTurns() // no way to know
    ;(creditLeft as any).mockResolvedValueOnce(0)
    ;(outOfCredit as any).mockResolvedValueOnce(true)
    await resumeSavedTurns()
    expect(fetch).not.toHaveBeenCalled()
    ;(creditLeft as any).mockResolvedValueOnce(20)
    await resumeSavedTurns()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
