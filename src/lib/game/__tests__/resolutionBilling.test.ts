// src/lib/game/__tests__/resolutionBilling.test.ts
// Metered per-scene billing: real AI cost (summed from AICostEntry) with a
// margin markup, not the flat per-tier guess this replaced.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => {
  const prisma: any = {
    $transaction: vi.fn((fn: any) => fn(prisma)),
    $executeRaw: vi.fn(),
    transaction: { findFirst: vi.fn() },
    scene: { findUnique: vi.fn() },
    playerAction: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    character: { findMany: vi.fn() },
    aICostEntry: { aggregate: vi.fn() },
  }
  return { prisma }
})
vi.mock('@/lib/monitoring', () => ({ reportError: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/payment/service', () => ({
  checkBalance: vi.fn(),
  chargeUpTo: vi.fn(),
  formatCurrency: (cents: number) => `$${(cents / 100).toFixed(2)}`,
}))

import { prisma } from '@/lib/prisma'
import { checkBalance, chargeUpTo } from '@/lib/payment/service'
import {
  amountDueCents,
  preflightPlayerAction,
  meteredChargeCents,
  preflightSceneBilling,
  chargeForSceneResolution,
  preflightSceneStart,
} from '../resolutionBilling'

const db = prisma as any

beforeEach(() => {
  vi.clearAllMocks()
  db.transaction.findFirst.mockResolvedValue(null)
  ;(chargeUpTo as any).mockImplementation(async (_tx: unknown, _uid: string, cents: number) => cents)
})

describe('meteredChargeCents', () => {
  it('applies the margin multiplier', () => {
    expect(meteredChargeCents(10)).toBe(30) // 10 * 3
  })

  it('floors at the minimum charge for cheap scenes', () => {
    expect(meteredChargeCents(0.1)).toBe(5)
    expect(meteredChargeCents(0)).toBe(5)
  })

  it('rounds up fractional cents', () => {
    expect(meteredChargeCents(2.01)).toBe(7) // 2.01 * 3 = 6.03 -> 7
  })
})

describe('preflightSceneBilling', () => {
  it('estimates from cost-so-far plus a buffer and checks affordability', async () => {
    db.scene.findUnique.mockResolvedValue({
      currentExchange: 1,
      participants: { userIds: ['u1', 'u2'] },
    })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 200_000 } }) // 20 cents raw
    db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'A' }, { id: 'u2', name: 'B' }])
    ;(checkBalance as any).mockResolvedValue({ sufficient: true, currentBalance: 1000 })

    const result = await preflightSceneBilling('scene1')

    // raw 20c -> metered 60c -> +20c buffer = 80c / 2 players = 40c
    expect(result).toEqual({ ok: true, playerCount: 2, costPerPlayer: 40 })
    expect(chargeUpTo).not.toHaveBeenCalled() // preflight never charges
  })

  it('blocks when a payer cannot cover the estimate', async () => {
    db.scene.findUnique.mockResolvedValue({
      currentExchange: 1,
      participants: { userIds: ['poor'] },
    })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 0 } })
    db.user.findMany.mockResolvedValue([{ id: 'poor', name: 'Poor' }])
    ;(checkBalance as any).mockResolvedValue({ sufficient: false, currentBalance: 0 })

    const result = await preflightSceneBilling('scene1')

    expect(result.ok).toBe(false)
    expect(result.error).toBe('Insufficient balance')
  })

  it('passes through with no charge when there is no one to bill', async () => {
    db.scene.findUnique.mockResolvedValue({ currentExchange: 1, participants: null })
    db.playerAction.findMany.mockResolvedValue([])

    const result = await preflightSceneBilling('scene1')

    expect(result).toEqual({ ok: true, playerCount: 0 })
  })
})

describe('chargeForSceneResolution', () => {
  it('charges the real metered total, split across participants', async () => {
    db.scene.findUnique.mockResolvedValue({
      sceneNumber: 3, currentExchange: 1, participants: { userIds: ['u1', 'u2'] },
    })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 300_000 } }) // 30 cents raw
    db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'A' }, { id: 'u2', name: 'B' }])
    ;(checkBalance as any).mockResolvedValue({ sufficient: true, currentBalance: 1000 })

    const result = await chargeForSceneResolution('camp1', 'scene1')

    // raw 30c -> metered 90c / 2 players = 45c each
    expect(result).toEqual({ ok: true, playerCount: 2, costPerPlayer: 45, shortfallCents: 0 })
    expect(chargeUpTo).toHaveBeenCalledTimes(2)
    expect(chargeUpTo).toHaveBeenCalledWith(
      db, 'u1', 45, expect.stringContaining('AI cost'),
      expect.objectContaining({ sceneId: 'scene1', campaignId: 'camp1' })
    )
  })

  it('falls back to distinct actors when the scene has no participant list (open scene)', async () => {
    db.scene.findUnique.mockResolvedValue({ sceneNumber: 1, currentExchange: 2, participants: null })
    db.playerAction.findMany.mockResolvedValue([{ userId: 'solo' }, { userId: 'solo' }])
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 50_000 } }) // 5 cents raw
    db.user.findMany.mockResolvedValue([{ id: 'solo', name: 'Solo Player' }])
    ;(checkBalance as any).mockResolvedValue({ sufficient: true, currentBalance: 1000 })

    const result = await chargeForSceneResolution('camp1', 'scene1')

    expect(db.playerAction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sceneId: 'scene1', exchangeNumber: 2 } })
    )
    expect(result).toEqual({ ok: true, playerCount: 1, costPerPlayer: 15, shortfallCents: 0 }) // 5c * 3 = 15c
    expect(chargeUpTo).toHaveBeenCalledTimes(1)
  })

  it('charges nobody and succeeds when there is truly no one to bill', async () => {
    db.scene.findUnique.mockResolvedValueOnce({ currentExchange: 1, participants: null })
    db.playerAction.findMany.mockResolvedValue([])

    const result = await chargeForSceneResolution('camp1', 'scene1')

    expect(result).toEqual({ ok: true, playerCount: 0, costPerPlayer: 0 })
    expect(chargeUpTo).not.toHaveBeenCalled()
  })

  it('takes what a short player has and does not pass the rest on', async () => {
    db.scene.findUnique.mockResolvedValue({
      sceneNumber: 1, currentExchange: 1, participants: { userIds: ['rich', 'poor'] },
    })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 100_000 } }) // 10c raw, 15c each
    ;(chargeUpTo as any).mockImplementation(async (_tx: unknown, uid: string, cents: number) =>
      uid === 'poor' ? 4 : cents
    )

    const result = await chargeForSceneResolution('camp1', 'scene1')

    expect(result).toEqual({ ok: true, playerCount: 2, costPerPlayer: 15, shortfallCents: 11 })
  })

  it('charges only what is new since the last settlement', async () => {
    db.scene.findUnique.mockResolvedValue({
      sceneNumber: 1, currentExchange: 2, participants: { userIds: ['u1'] },
    })
    db.transaction.findFirst.mockResolvedValue({ metadata: { rawCostCents: 5 } })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 90_000 } }) // 9c raw in total

    expect((await chargeForSceneResolution('camp1', 'scene1')).costPerPlayer).toBe(12) // 27 - 15

    db.transaction.findFirst.mockResolvedValue({ metadata: { rawCostCents: 9 } })
    ;(chargeUpTo as any).mockClear()
    expect((await chargeForSceneResolution('camp1', 'scene1')).costPerPlayer).toBe(0)
    expect(chargeUpTo).not.toHaveBeenCalled()
  })

  it('reports a failure instead of throwing, so the turn is never narrated twice', async () => {
    db.$transaction.mockRejectedValueOnce(new Error('db down'))
    expect((await chargeForSceneResolution('camp1', 'scene1')).ok).toBe(false)
  })

  it('reports scene not found', async () => {
    db.scene.findUnique.mockResolvedValue(null)

    const result = await chargeForSceneResolution('camp1', 'missing')

    expect(result).toEqual({ ok: false, error: 'Scene not found' })
  })
})


describe('preflightSceneStart with no roster (#487 regression)', () => {
  // An OPEN scene is started with no characters at all — story/page.tsx
  // calls handleStartNewScene() with no argument ("No character IDs - AI
  // chooses based on story flow"), which posts `{}`. The route then reads
  // characterIds as undefined.
  //
  // This crashed on `characterIds.length`, so the default way to start a
  // scene — the button on the "No Active Scene" empty state, the first
  // thing a new player ever presses — returned 500 "Failed to create
  // scene" every time. A player who hit it could not begin at all.

  beforeEach(() => {
    ;(checkBalance as any).mockResolvedValue({ sufficient: true, currentBalance: 10_000 })
    db.user.findMany.mockResolvedValue([{ id: 'user-1', name: 'Tre', email: 't@example.com' }])
  })

  it('does not throw when characterIds is undefined', async () => {
    const result = await preflightSceneStart(undefined, 'user-1')
    expect(result.ok).toBe(true)
    // Nobody to look up, so the requester pays — the same fallback an
    // empty array already took.
    expect(db.character.findMany).not.toHaveBeenCalled()
  })

  it('treats null and an empty array the same way', async () => {
    for (const roster of [null, []] as (string[] | null)[]) {
      const result = await preflightSceneStart(roster, 'user-1')
      expect(result.ok).toBe(true)
    }
  })

  it('bills the requester when there is no roster', async () => {
    const result = await preflightSceneStart(undefined, 'user-1')
    expect(result.ok && result.playerCount).toBe(1)
    expect(checkBalance).toHaveBeenCalledWith('user-1', expect.any(Number))
  })

  it('still looks up a roster when one is given', async () => {
    db.character.findMany.mockResolvedValue([{ userId: 'user-2' }, { userId: 'user-3' }])
    const result = await preflightSceneStart(['c1', 'c2'], 'user-1')
    expect(db.character.findMany).toHaveBeenCalled()
    expect(result.ok && result.playerCount).toBe(2)
  })
})

describe('amountDueCents', () => {
  it('applies the minimum charge once per scene, not once per turn', () => {
    expect(amountDueCents(0.5, null)).toBe(5)
    expect(amountDueCents(1, 0.5)).toBe(0)
    expect(amountDueCents(3, 1)).toBe(4)
  })
})

describe('preflightPlayerAction', () => {
  beforeEach(() => {
    db.scene.findUnique.mockResolvedValue({ currentExchange: 0, participants: { userIds: ['u1'] } })
    db.aICostEntry.aggregate.mockResolvedValue({ _sum: { costMicros: 0 } })
  })

  it('checks only the player acting, for their share', async () => {
    ;(checkBalance as any).mockResolvedValue({ sufficient: true, currentBalance: 100 })
    expect(await preflightPlayerAction('scene1', 'u2')).toEqual({ ok: true, playerCount: 2, costPerPlayer: 13 })
    expect(checkBalance).toHaveBeenCalledTimes(1)
    expect(checkBalance).toHaveBeenCalledWith('u2', 13)
  })

  it('refuses a player who cannot cover the turn', async () => {
    ;(checkBalance as any).mockResolvedValue({ sufficient: false, currentBalance: 3 })
    const result = await preflightPlayerAction('scene1', 'u1')
    expect(result.ok).toBe(false)
    expect(result.details).toContain('$0.03')
  })
})
