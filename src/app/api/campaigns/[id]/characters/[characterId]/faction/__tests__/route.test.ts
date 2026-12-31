import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/factionAccount', () => ({ factionsLedBy: vi.fn(async () => [{ id: 'f1', name: 'House Vale', parts: [] }]) }))
vi.mock('@/lib/prisma', () => ({ prisma: { character: { findUnique: vi.fn() } } }))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { factionsLedBy } from '@/lib/game/factionAccount'
import { GET } from '../route'

const db = prisma as any
const get = () => GET(new NextRequest('http://localhost/x'), { params: { id: 'camp1', characterId: 'char1' } })

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'owner' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  db.character.findUnique.mockResolvedValue({ id: 'char1', userId: 'owner', campaignId: 'camp1' })
})

describe('who may read how a faction stands', () => {
  it('turns away strangers, other players and other campaigns', async () => {
    ;(getUser as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    ;(getCampaignMembership as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(403)
    db.character.findUnique.mockResolvedValueOnce({ id: 'char1', userId: 'owner', campaignId: 'other' })
    expect((await get()).status).toBe(404)
    ;(getUser as any).mockResolvedValueOnce({ userId: 'another-player' })
    expect((await get()).status).toBe(403)
    expect(factionsLedBy).not.toHaveBeenCalled()
  })

  it('shows its player, and an admin', async () => {
    expect(await (await get()).json()).toMatchObject({ factions: [{ name: 'House Vale' }] })
    expect(factionsLedBy).toHaveBeenLastCalledWith('char1', true)
    ;(getUser as any).mockResolvedValue({ userId: 'admin' })
    ;(getCampaignMembership as any).mockResolvedValue({ role: 'ADMIN' })
    expect((await get()).status).toBe(200)
    expect(factionsLedBy).toHaveBeenLastCalledWith('char1', false)
  })
})
