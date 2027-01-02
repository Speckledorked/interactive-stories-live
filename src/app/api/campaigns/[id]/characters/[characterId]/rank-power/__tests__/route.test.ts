import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({ prisma: { character: { findUnique: vi.fn() } } }))
vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/rankNeeds', () => ({ holdRankPower: vi.fn() }))
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { holdRankPower } from '@/lib/game/rankNeeds'
import { POST } from '../route'

const post = async (body: object = { powerId: 'p' }) =>
  (await POST(new NextRequest('http://x/', { method: 'POST', body: JSON.stringify(body) }), { params: { id: 'c', characterId: 'h' } })).status
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUser).mockResolvedValue({ userId: 'u' } as any)
  vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'PLAYER' } as any)
  vi.mocked(prisma.character.findUnique).mockResolvedValue({ userId: 'u' } as any)
  vi.mocked(holdRankPower).mockResolvedValue(true)
})

it('is for whoever the character belongs to, or who runs the campaign', async () => {
  expect(await post()).toBe(200)
  expect(holdRankPower).toHaveBeenCalledWith('c', 'h', 'p')
  vi.mocked(prisma.character.findUnique).mockResolvedValue({ userId: 'other' } as any)
  expect(await post()).toBe(403)
  vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'ADMIN' } as any)
  expect(await post()).toBe(200)
  vi.mocked(getCampaignMembership).mockResolvedValue(null as any)
  expect(await post()).toBe(403)
  vi.mocked(getUser).mockResolvedValue(null as any)
  expect(await post()).toBe(401)
})

it('refuses what is not there, not said or not open to them', async () => {
  expect(await post({})).toBe(400)
  vi.mocked(holdRankPower).mockResolvedValue(false)
  expect(await post()).toBe(409)
  vi.mocked(prisma.character.findUnique).mockResolvedValue(null)
  expect(await post()).toBe(404)
})
