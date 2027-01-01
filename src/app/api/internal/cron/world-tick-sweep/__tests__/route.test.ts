// src/app/api/internal/cron/world-tick-sweep/__tests__/route.test.ts
// #135 (cont.) — the daily world-turn cron entry point had no test
// coverage: the CRON_SECRET auth gate (including the "secret not even
// configured" case, which must also reject rather than accept anything),
// and that each maintenance step's failure is caught and logged rather
// than aborting the sweep, were both unverified.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/game/worldTurnSweep', () => ({ sweepWorldTurnsForAllCampaigns: vi.fn() }))
vi.mock('@/lib/game/resolutionQueue', () => ({ sweepGloballyStuckResolutionJobs: vi.fn(), resumeSavedTurns: vi.fn() }))
// #408: the sweep now prunes the history it just added to, scoped to the
// campaigns that actually ticked.
vi.mock('@/lib/game/retention', () => ({ pruneCampaignHistory: vi.fn(), pruneGlobalTables: vi.fn() }))
vi.mock('@/lib/notifications/turn-tracker', () => ({
  TurnTracker: { sendPeriodicReminders: vi.fn(), checkExpiredTurns: vi.fn(), notifyOverdueTurns: vi.fn() },
}))
// #506: the retention loop's outward half rides this same cron.
vi.mock('@/lib/notifications/winBackSweep', () => ({ sweepWinBackEmails: vi.fn() }))

import { sweepWorldTurnsForAllCampaigns } from '@/lib/game/worldTurnSweep'
import { sweepGloballyStuckResolutionJobs } from '@/lib/game/resolutionQueue'
import { TurnTracker } from '@/lib/notifications/turn-tracker'
import { pruneGlobalTables } from '@/lib/game/retention'
import { sweepWinBackEmails } from '@/lib/notifications/winBackSweep'
import { GET } from '../route'

const ORIGINAL_SECRET = process.env.CRON_SECRET

function req(secret?: string) {
  return new NextRequest('http://localhost/api/internal/cron/world-tick-sweep', {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'sweep-secret'
  ;(sweepGloballyStuckResolutionJobs as any).mockResolvedValue(undefined)
  ;(TurnTracker.sendPeriodicReminders as any).mockResolvedValue(undefined)
  ;(TurnTracker.checkExpiredTurns as any).mockResolvedValue(0)
  ;(TurnTracker.notifyOverdueTurns as any).mockResolvedValue(0)
  ;(sweepWinBackEmails as any).mockResolvedValue({ considered: 0, sent: 0, failed: 0, skipped: {} })
  ;(sweepWorldTurnsForAllCampaigns as any).mockResolvedValue({ ticked: 0, campaignsChecked: 0, failed: 0, skippedAtCap: 0, skippedOutOfTime: 0, tickedCampaignIds: [] })
  // #501: the platform-wide retention pass, which runs regardless of what
  // ticked — per-campaign pruning only reaches campaigns that did.
  ;(pruneGlobalTables as any).mockResolvedValue({ notificationsDeleted: 0, analyticsEventsDeleted: 0 })
})

afterEach(() => {
  process.env.CRON_SECRET = ORIGINAL_SECRET
})

describe('GET', () => {
  it('rejects a missing Authorization header', async () => {
    const response = await GET(req())
    expect(response.status).toBe(401)
    expect(sweepWorldTurnsForAllCampaigns).not.toHaveBeenCalled()
  })

  it('rejects the wrong secret', async () => {
    const response = await GET(req('wrong-secret'))
    expect(response.status).toBe(401)
  })

  it('rejects everything when CRON_SECRET is not configured, not just anything', async () => {
    delete process.env.CRON_SECRET
    const response = await GET(req('anything'))
    expect(response.status).toBe(401)
  })

  it('runs the sweep and returns its result for the correct secret', async () => {
    ;(sweepWorldTurnsForAllCampaigns as any).mockResolvedValue({ ticked: 2, campaignsChecked: 5, failed: 0, skippedAtCap: 3, skippedOutOfTime: 0, tickedCampaignIds: [] })
    const response = await GET(req('sweep-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ticked: 2, campaignsChecked: 5, failed: 0, skippedAtCap: 3, skippedOutOfTime: 0, tickedCampaignIds: [], prunedRows: 0, globalPrunedRows: 0 })
  })

  it('does not abort the sweep when a maintenance step throws', async () => {
    ;(sweepGloballyStuckResolutionJobs as any).mockRejectedValue(new Error('stuck-job sweep down'))
    ;(TurnTracker.sendPeriodicReminders as any).mockRejectedValue(new Error('reminders down'))
    ;(TurnTracker.checkExpiredTurns as any).mockRejectedValue(new Error('expired-turn sweep down'))
    ;(TurnTracker.notifyOverdueTurns as any).mockRejectedValue(new Error('overdue-notification sweep down'))
    const response = await GET(req('sweep-secret'))
    expect(response.status).toBe(200)
    expect(sweepWorldTurnsForAllCampaigns).toHaveBeenCalled()
  })

  it('#320: runs the overdue-turn notification sweep', async () => {
    const response = await GET(req('sweep-secret'))
    expect(response.status).toBe(200)
    expect(TurnTracker.notifyOverdueTurns).toHaveBeenCalled()
  })
})

describe('platform-wide retention (#501)', () => {
  it('runs regardless of whether anything ticked', async () => {
    // The gap the issue names: per-campaign retention only reaches
    // campaigns that TICKED, so a dormant campaign is pruned never — and a
    // user who stopped playing accumulates notifications forever, because
    // no campaign of theirs is ticking to carry the pass.
    ;(sweepWorldTurnsForAllCampaigns as any).mockResolvedValue({
      ticked: 0, campaignsChecked: 0, failed: 0, skippedAtCap: 0, skippedOutOfTime: 0, tickedCampaignIds: [],
    })

    await GET(req('sweep-secret'))

    expect(pruneGlobalTables).toHaveBeenCalled()
  })

  it('reports what it removed', async () => {
    ;(pruneGlobalTables as any).mockResolvedValue({ notificationsDeleted: 7, analyticsEventsDeleted: 3 })
    const response = await GET(req('sweep-secret'))
    expect((await response.json()).globalPrunedRows).toBe(10)
  })

  it('does not fail the sweep when it throws', async () => {
    // Retention must never be the reason a world turn's own result is
    // lost — the same contract the per-campaign pass already follows.
    ;(pruneGlobalTables as any).mockRejectedValue(new Error('db down'))
    const response = await GET(req('sweep-secret'))
    expect(response.status).toBe(200)
  })

  // #506: ordering and isolation.
  it('sweeps win-backs AFTER the world turn that produces what they report', async () => {
    // Running it first would mail people yesterday's news and skip anyone
    // whose world only moved on this invocation.
    const order: string[] = []
    ;(sweepWorldTurnsForAllCampaigns as any).mockImplementation(async () => {
      order.push('world-turn')
      return { ticked: 0, campaignsChecked: 0, failed: 0, skippedAtCap: 0, skippedOutOfTime: 0, tickedCampaignIds: [] }
    })
    ;(sweepWinBackEmails as any).mockImplementation(async () => {
      order.push('win-back')
      return { considered: 0, sent: 0, failed: 0, skipped: {} }
    })

    await GET(req('sweep-secret'))

    expect(order).toEqual(['world-turn', 'win-back'])
  })

  it('still reports the turn when the win-back sweep throws', async () => {
    // Nobody's mail is worth failing the turn that moved the world for
    // everyone.
    ;(sweepWinBackEmails as any).mockRejectedValue(new Error('smtp down'))

    const response = await GET(req('sweep-secret'))

    expect(response.status).toBe(200)
  })
})
