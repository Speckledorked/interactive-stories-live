import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({ prisma: { location: { findFirst: vi.fn(async () => null) }, campaign: { update: vi.fn() } } }))
vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/worldMap/view', () => ({ worldMapFor: vi.fn(async () => ({ turn: 4, places: [] })) }))
vi.mock('@/lib/game/worldMap/chart', () => ({ chartWorld: vi.fn() }))
vi.mock('@/lib/game/worldMap/pictureFile', () => ({ movePlace: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({ AI_ACTION_LIMIT: {}, checkRateLimit: vi.fn(async () => ({ allowed: true })), rateLimitExceededResponse: vi.fn(() => new Response(null, { status: 429 })) }))

import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { worldMapFor } from '@/lib/game/worldMap/view'
import { chartWorld } from '@/lib/game/worldMap/chart'
import { checkRateLimit } from '@/lib/rateLimit'
import { movePlace } from '@/lib/game/worldMap/pictureFile'
import { GET, PATCH, POST } from '../route'

const get = () => GET(new NextRequest('http://localhost/x'), { params: { id: 'camp1' } })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUser).mockResolvedValue({ userId: 'u1' } as any)
  vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'PLAYER' } as any)
})

describe('GET world-map', () => {
  it('is for members only, and draws nothing for anybody else', async () => {
    vi.mocked(getUser).mockResolvedValueOnce(null as any)
    expect((await get()).status).toBe(401)
    vi.mocked(getCampaignMembership).mockResolvedValueOnce(null as any)
    expect((await get()).status).toBe(403)
    expect(worldMapFor).not.toHaveBeenCalled()
  })

  it('draws the map as this viewer may see it', async () => {
    const response = await get()
    expect(await response.json()).toEqual({ turn: 4, places: [] })
    expect(worldMapFor).toHaveBeenCalledWith('camp1', { userId: 'u1', role: 'PLAYER', everything: false })
    await GET(new NextRequest('http://localhost/x?everything=1'), { params: { id: 'camp1' } })
    expect(worldMapFor).toHaveBeenLastCalledWith('camp1', { userId: 'u1', role: 'PLAYER', everything: true })
  })

  it('says so when the map cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(worldMapFor).mockRejectedValueOnce(new Error('no'))
    expect((await get()).status).toBe(500)
  })
})

describe('POST world-map', () => {
  const post = () => POST(new NextRequest('http://localhost/x', { method: 'POST' }), { params: { id: 'camp1' } })

  it('is for admins only, and not too often', async () => {
    expect((await post()).status).toBe(403)
    vi.mocked(getUser).mockResolvedValueOnce(null as any)
    expect((await post()).status).toBe(401)
    vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'ADMIN' } as any)
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as any)
    expect((await post()).status).toBe(429)
    expect(chartWorld).not.toHaveBeenCalled()
  })

  it('redraws, and says so plainly when it could not', async () => {
    vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'ADMIN' } as any)
    vi.mocked(chartWorld).mockResolvedValueOnce({ placed: 3, added: ['High Pass'], fromWikiMap: 0 })
    expect(await (await post()).json()).toEqual({ added: ['High Pass'], map: { turn: 4, places: [] } })
    expect(chartWorld).toHaveBeenCalledWith('camp1', 'redraw')
    vi.mocked(chartWorld).mockResolvedValueOnce(null)
    expect((await post()).status).toBe(502)
  })
})

describe('PATCH world-map', () => {
  const patch = (body: unknown) => PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify(body) }), { params: { id: 'camp1' } })
  const to = { placeId: 'l1', x: 10, y: 20 }

  it('lets an admin move a place, and nobody else', async () => {
    expect((await patch(to)).status).toBe(403)
    expect(movePlace).not.toHaveBeenCalled()
    vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'ADMIN' } as any)
    vi.mocked(movePlace).mockResolvedValueOnce(true)
    expect((await patch(to)).status).toBe(200)
    expect(movePlace).toHaveBeenCalledWith('camp1', 'l1', { x: 10, y: 20 })
    vi.mocked(movePlace).mockResolvedValueOnce(false)
    expect((await patch(to)).status).toBe(404)
    expect((await patch({ placeId: 'l1', x: 'a' })).status).toBe(400)
  })

  it('lets an admin say what the world is called, unless another one is', async () => {
    expect((await patch({ worldName: 'Weald' })).status).toBe(403)
    vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'ADMIN' } as any)
    expect((await patch({ worldName: ' ' })).status).toBe(400)
    vi.mocked(prisma.location.findFirst).mockResolvedValueOnce({ id: 'l1' } as any)
    expect((await patch({ worldName: 'Earth' })).status).toBe(409)
    expect(prisma.campaign.update).not.toHaveBeenCalled()
    expect((await patch({ worldName: ' Weald ' })).status).toBe(200)
    expect(prisma.campaign.update).toHaveBeenCalledWith({ where: { id: 'camp1' }, data: { worldName: 'Weald' } })
  })
})
