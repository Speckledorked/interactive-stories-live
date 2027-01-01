// src/app/api/campaigns/[id]/quests/__tests__/route.test.ts
// #135 (cont.) — the member-facing quest log had no test coverage: this
// route was called out as a deliberate fix (getUser() instead of hand-
// rolled token parsing that bypassed session revocation), which itself
// had never been verified.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: { quest: { findMany: vi.fn() }, nPC: { findMany: vi.fn() } },
}))

vi.mock('@/lib/api/worldEventFog', () => ({ buildWorldEventFog: vi.fn(async () => (e: { id: string }) => e.id !== 'hidden') }))
vi.mock('@/lib/game/eventTrace', () => ({
  getTraceEvent: vi.fn(async (_c: string, id: string) => ({ id })),
  tellEvents: vi.fn(async (_c: string, _r: string, events: Array<{ id: string }>) => events.map((e) => ({ id: e.id, text: 'Goods have stopped reaching Fordwick.' }))),
}))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { GET } from '../route'

const db = prisma as any

function req() {
  return new NextRequest('http://localhost/api/campaigns/camp1/quests')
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
    expect(db.quest.findMany).not.toHaveBeenCalled()
  })

  it('returns the campaign\'s quests, most recently updated first', async () => {
    db.quest.findMany.mockResolvedValue([{ id: 'q1', name: 'Find the Amulet' }])
    const response = await GET(req(), { params: { id: 'camp1' } })
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.quests).toEqual([{ id: 'q1', name: 'Find the Amulet', because: null, giverPortraitUrl: null }])
    expect(db.quest.findMany).toHaveBeenCalledWith({ where: { campaignId: 'camp1' }, orderBy: { updatedAt: 'desc' } })
  })

  it('adds the giver\'s portrait, but only for a giver the viewer has discovered', async () => {
    db.quest.findMany.mockResolvedValue([{ id: 'q1', givenByNpcId: 'n1' }, { id: 'q2', givenByNpcId: 'hidden' }])
    db.nPC.findMany.mockResolvedValue([{ id: 'n1', portraitUrl: 'https://blob.example/n1.webp' }])
    const body = await (await GET(req(), { params: { id: 'camp1' } })).json()
    expect(body.quests.map((q: any) => q.giverPortraitUrl)).toEqual(['https://blob.example/n1.webp', null])
    expect(db.nPC.findMany.mock.calls[0][0].where).toMatchObject({ campaignId: 'camp1', isDiscovered: true })
  })

  it('returns 500 on an unexpected error', async () => {
    db.quest.findMany.mockRejectedValue(new Error('db down'))
    const response = await GET(req(), { params: { id: 'camp1' } })
    expect(response.status).toBe(500)
  })

  it('says what raised a quest, unless the viewer may not know of it, and keeps the workings back', async () => {
    const quest = (id: string, causeEventId: string | null) => ({ id, causeEventId, needKind: 'ROAD', needTargetId: 'r1', offeredTurn: 4, givenByNpcId: null })
    db.quest.findMany.mockResolvedValue([quest('a', 'seen'), quest('b', 'hidden'), quest('c', null)])
    const { quests } = await (await GET(req(), { params: { id: 'camp1' } })).json()
    expect(quests.map((q: any) => q.because)).toEqual([{ eventId: 'seen', text: 'Goods have stopped reaching Fordwick.' }, null, null])
    expect(Object.keys(quests[0])).not.toEqual(expect.arrayContaining(['needKind']))
  })
})
