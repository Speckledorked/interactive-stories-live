import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: { character: { findFirst: vi.fn() }, nPC: { findFirst: vi.fn() } } }))
vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/portraits', () => ({ requestPortrait: vi.fn() }))

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { requestPortrait } from '@/lib/game/portraits'
import { GET, POST } from '../route'

const db = prisma as any
const params = { params: { id: 'camp1' } }
const post = (body: unknown) =>
  POST(new NextRequest('http://x/api', { method: 'POST', body: JSON.stringify(body) }), params)
const row = { portraitUrl: null, portraitStatus: 'NONE', portraitRequestedAt: null }

beforeEach(() => {
  vi.resetAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'u1' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  ;(requestPortrait as any).mockResolvedValue(true)
})

describe('portraits route', () => {
  it('lets a player paint their own character but nobody else\'s', async () => {
    db.character.findFirst.mockResolvedValue({ ...row, userId: 'u1' })
    expect((await post({ kind: 'character', id: 'c1' })).status).toBe(202)
    db.character.findFirst.mockResolvedValue({ ...row, userId: 'u2' })
    expect((await post({ kind: 'character', id: 'c2' })).status).toBe(403)
    expect(requestPortrait).toHaveBeenCalledTimes(1)
    expect(requestPortrait).toHaveBeenCalledWith('character', 'c1')
  })

  it('keeps NPC portraits to admins', async () => {
    db.nPC.findFirst.mockResolvedValue(row)
    expect((await post({ kind: 'npc', id: 'n1' })).status).toBe(403)
    ;(getCampaignMembership as any).mockResolvedValue({ role: 'ADMIN' })
    expect((await post({ kind: 'npc', id: 'n1' })).status).toBe(202)
  })

  it('looks NPCs up inside the campaign and the fog of war', async () => {
    db.nPC.findFirst.mockResolvedValue(null)
    const res = await GET(new NextRequest('http://x/api?kind=npc&id=n1'), params)
    expect(res.status).toBe(404)
    expect(db.nPC.findFirst.mock.calls[0][0].where).toEqual({ id: 'n1', campaignId: 'camp1', isDiscovered: true })
  })

  it('refuses a stranger, and a repeat', async () => {
    db.character.findFirst.mockResolvedValue({ ...row, userId: 'u1' })
    ;(requestPortrait as any).mockResolvedValue(false)
    expect((await post({ kind: 'character', id: 'c1' })).status).toBe(429)
    ;(getCampaignMembership as any).mockResolvedValue(null)
    expect((await post({ kind: 'character', id: 'c1' })).status).toBe(403)
  })
})
