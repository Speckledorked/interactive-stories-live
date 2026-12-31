import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: { analyticsEvent: { findMany: vi.fn() }, transaction: { findMany: vi.fn() } },
}))

import { prisma } from '@/lib/prisma'
import { getMoneyFunnel } from '../events'

describe('getMoneyFunnel', () => {
  it('counts people at each step and money only from real purchases', async () => {
    vi.mocked(prisma.analyticsEvent.findMany).mockImplementation((({ where }: any) =>
      Promise.resolve(where.type === 'PAYWALL_SHOWN' ? [{ userId: 'a' }, { userId: 'b' }, { userId: 'c' }] : [{ userId: 'a' }, { userId: 'b' }])) as any)
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([
      { userId: 'a', amount: 500 },
      { userId: 'a', amount: 1500 },
    ] as any)

    expect(await getMoneyFunnel()).toEqual({ hitPaywall: 3, startedCheckout: 2, paid: 1, purchases: 2, totalDollars: 20 })
    // The welcome credit is a credit too, but nobody paid for it.
    expect(vi.mocked(prisma.transaction.findMany).mock.calls[0][0]!.where).toMatchObject({ stripeSessionId: { not: null } })
  })
})
