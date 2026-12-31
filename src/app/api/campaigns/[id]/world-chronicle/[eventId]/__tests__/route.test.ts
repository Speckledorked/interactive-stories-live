// The gate, and that a hidden event cannot be told apart from a missing one.
// The walking itself is covered in eventTrace.liveDb.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    worldEvent: { findFirst: vi.fn() },
    worldEventCause: { findMany: vi.fn() },
    faction: { findMany: vi.fn() },
    nPC: { findMany: vi.fn() },
    location: { findMany: vi.fn() },
    clock: { findMany: vi.fn() },
  },
}))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { GET } from '../route'

const db = prisma as any
const call = () => GET(new NextRequest('http://localhost/x'), { params: { id: 'camp1', eventId: 'e1' } })

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'p1' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  for (const model of ['faction', 'nPC', 'location', 'clock']) db[model].findMany.mockResolvedValue([])
  db.worldEventCause.findMany.mockResolvedValue([])
  db.worldEvent.findFirst.mockResolvedValue({
    id: 'e1', turnNumber: 3, createdAt: new Date(), type: 'faction.stability', significant: true,
    targetType: 'FACTION', targetId: 'f1', targetName: 'The Iron Company',
    previousValue: '60', newValue: '40', relatedIds: [],
  })
})

describe('GET /api/campaigns/[id]/world-chronicle/[eventId]', () => {
  it('requires a signed-in member', async () => {
    ;(getUser as any).mockResolvedValue(null)
    expect((await call()).status).toBe(401)
    ;(getUser as any).mockResolvedValue({ userId: 'p1' })
    ;(getCampaignMembership as any).mockResolvedValue(null)
    expect((await call()).status).toBe(403)
  })

  it('answers a hidden event exactly as it answers a missing one', async () => {
    const hidden = await call()
    db.worldEvent.findFirst.mockResolvedValue(null)
    const missing = await call()
    expect([hidden.status, await hidden.json()]).toEqual([missing.status, await missing.json()])
    expect(hidden.status).toBe(404)
  })

  it('never asks for the GM-grade reason', async () => {
    db.faction.findMany.mockResolvedValue([{ id: 'f1' }])
    const response = await call()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.causes).toEqual([])
    expect(db.worldEvent.findFirst.mock.calls[0][0].select).not.toHaveProperty('reason')
  })
})
