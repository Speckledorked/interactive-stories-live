import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/worldMap/view', () => ({ worldMapFor: vi.fn(async () => ({ turn: 4, places: [] })) }))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { worldMapFor } from '@/lib/game/worldMap/view'
import { GET } from '../route'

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
    expect(worldMapFor).toHaveBeenCalledWith('camp1', 'PLAYER')
  })

  it('says so when the map cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(worldMapFor).mockRejectedValueOnce(new Error('no'))
    expect((await get()).status).toBe(500)
  })
})
