import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/rollsShown', () => ({ rollsShownFor: vi.fn() }))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { rollsShownFor } from '@/lib/game/rollsShown'
import { GET } from '../route'

const get = () => GET(new NextRequest('http://localhost/x'), { params: { id: 'camp1', sceneId: 'scene1' } })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUser).mockResolvedValue({ userId: 'u1' } as any)
  vi.mocked(getCampaignMembership).mockResolvedValue({ role: 'PLAYER' } as any)
  vi.mocked(rollsShownFor).mockResolvedValue([{ id: 'r1', dice: [4, 5], total: 11, band: 'full' }] as any)
})

describe('GET scene rolls', () => {
  it('is for members only', async () => {
    vi.mocked(getUser).mockResolvedValueOnce(null as any)
    expect((await get()).status).toBe(401)
    vi.mocked(getCampaignMembership).mockResolvedValueOnce(null as any)
    expect((await get()).status).toBe(403)
    expect(rollsShownFor).not.toHaveBeenCalled()
  })

  it('returns the persisted rolls as this viewer may see them', async () => {
    const response = await get()
    expect(await response.json()).toEqual({ rolls: [{ id: 'r1', dice: [4, 5], total: 11, band: 'full' }] })
    expect(rollsShownFor).toHaveBeenCalledWith('camp1', 'scene1', { userId: 'u1', role: 'PLAYER' })
  })

  it('404s when the scene is not in this campaign', async () => {
    vi.mocked(rollsShownFor).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(404)
  })
})
