// src/app/api/campaigns/[id]/archetypes/__tests__/route.test.ts
// #135 (cont.) — the character-creation archetype list had no test
// coverage: the membership gate was unverified.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    campaignArchetype: { findMany: vi.fn() },
    campaignCapability: { findMany: vi.fn().mockResolvedValue([]) },
    campaign: { findUnique: vi.fn() },
  },
}))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { GET } from '../route'

const db = prisma as any

function req() {
  return new NextRequest('http://localhost/api/campaigns/camp1/archetypes')
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'player1' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
})

describe('GET', () => {
  it('rejects an unauthenticated request', async () => {
    ;(getUser as any).mockResolvedValue(null)
    const response = await GET(req(), { params: { id: 'camp1' } })
    expect(response.status).toBe(401)
  })

  it('rejects a non-member', async () => {
    ;(getCampaignMembership as any).mockResolvedValue(null)
    const response = await GET(req(), { params: { id: 'camp1' } })
    expect(response.status).toBe(403)
    expect(db.campaignArchetype.findMany).not.toHaveBeenCalled()
  })

  it('returns the campaign\'s archetypes', async () => {
    db.campaignArchetype.findMany.mockResolvedValue([{ id: 'a1', name: 'The Outsider', originFamiliarity: 'OUTSIDER', startingTier: null, startingCapabilityKeys: [], takenAt: null, replacedAt: null, createdAt: new Date(0) }])
    db.campaign.findUnique.mockResolvedValue({ advancementTrack: { tiers: [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }] } })
    const response = await GET(req(), { params: { id: 'camp1' } })
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.archetypes).toMatchObject([{ id: 'a1', name: 'The Outsider', startingTier: 'none', startsAs: 'Begins without a rank.' }])
  })

  it('keeps taken cards back, says one is coming, and a repeat look asks for none', async () => {
    db.campaign.findUnique.mockResolvedValue({ advancementTrack: null })
    const row = { originFamiliarity: 'NATIVE', startingTier: null, startingCapabilityKeys: [], createdAt: new Date(0), replacedAt: null }
    db.campaignArchetype.findMany.mockResolvedValue([{ ...row, id: 'a1', takenAt: null }, { ...row, id: 'a2', takenAt: new Date() }])
    const body = await (await GET(new NextRequest('http://localhost/api/campaigns/camp1/archetypes?waiting=1'), { params: { id: 'camp1' } })).json()
    expect(body).toMatchObject({ archetypes: [{ id: 'a1' }], coming: 1 })
    expect(body.archetypes).toHaveLength(1)
    expect(db.campaignArchetype.findMany).toHaveBeenCalledTimes(1)
  })

  it('returns 500 on an unexpected error', async () => {
    db.campaignArchetype.findMany.mockRejectedValue(new Error('db down'))
    const response = await GET(req(), { params: { id: 'camp1' } })
    expect(response.status).toBe(500)
  })
})
