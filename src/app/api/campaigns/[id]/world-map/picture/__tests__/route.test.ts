import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/worldMap/view', () => ({ worldMapFor: vi.fn(async () => ({ turn: 4 })) }))
vi.mock('@/lib/game/worldMap/pictureFile', () => ({ BadPicture: class extends Error {}, pictureFor: vi.fn(), setPicture: vi.fn(), removePicture: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({ AI_ACTION_LIMIT: {}, checkRateLimit: vi.fn(async () => ({ allowed: true })), rateLimitExceededResponse: vi.fn(() => new Response(null, { status: 429 })) }))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { BadPicture, pictureFor, removePicture, setPicture } from '@/lib/game/worldMap/pictureFile'
import { checkRateLimit } from '@/lib/rateLimit'
import { DELETE, GET, PUT } from '../route'

const at = { params: { id: 'c1' } }
const req = (method = 'GET', body?: Uint8Array, query = '') => new NextRequest(`http://localhost/x${query}`, { method, ...(body ? { body } : {}) } as any)
const as = (role: string | null) => vi.mocked(getCampaignMembership).mockResolvedValue((role ? { role } : null) as any)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUser).mockResolvedValue({ userId: 'u1' } as any)
  as('PLAYER')
})

it('shows members the picture as they may see it, and is never kept by a cache', async () => {
  vi.mocked(pictureFor).mockResolvedValueOnce(Buffer.from('img'))
  const response = await GET(req('GET', undefined, '?everything=1'), at)
  expect(await response.text()).toBe('img')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(pictureFor).toHaveBeenCalledWith('c1', { userId: 'u1', role: 'PLAYER', everything: true })
  vi.mocked(pictureFor).mockResolvedValueOnce(null)
  expect((await GET(req(), at)).status).toBe(404)
  as(null)
  expect((await GET(req(), at)).status).toBe(403)
  vi.mocked(getUser).mockResolvedValueOnce(null as any)
  expect((await GET(req(), at)).status).toBe(401)
})

describe('changing it', () => {
  const some = new Uint8Array([1, 2])
  it('is for admins only', async () => {
    expect((await PUT(req('PUT', some), at)).status).toBe(403)
    expect((await DELETE(req('DELETE'), at)).status).toBe(403)
    vi.mocked(getUser).mockResolvedValue(null as any)
    expect((await PUT(req('PUT', some), at)).status).toBe(401)
    expect(setPicture).not.toHaveBeenCalled()
    expect(removePicture).not.toHaveBeenCalled()
  })
  it('puts one in, unless it is too big, too soon or no picture', async () => {
    as('ADMIN')
    vi.mocked(setPicture).mockResolvedValueOnce({ pinned: 3, estimated: 1, unread: false })
    expect(await (await PUT(req('PUT', some), at)).json()).toEqual({ pinned: 3, estimated: 1, unread: false, map: { turn: 4 } })
    vi.mocked(setPicture).mockRejectedValueOnce(new BadPicture('Not a picture.'))
    const bad = await PUT(req('PUT', some), at)
    expect([bad.status, (await bad.json()).error]).toEqual([400, 'Not a picture.'])
    expect((await PUT(req('PUT', new Uint8Array(4_500_000)), at)).status).toBe(413)
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as any)
    expect((await PUT(req('PUT', some), at)).status).toBe(429)
  })
  it('takes it out', async () => {
    as('ADMIN')
    expect((await DELETE(req('DELETE'), at)).status).toBe(200)
    expect(removePicture).toHaveBeenCalledWith('c1')
  })
})
