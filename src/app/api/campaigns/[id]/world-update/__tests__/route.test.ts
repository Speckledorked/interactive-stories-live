import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ requireCampaignAdmin: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({
  AI_ACTION_LIMIT: { bucket: 'ai-action', limit: 10, windowSeconds: 60 },
  checkRateLimit: vi.fn(),
  rateLimitExceededResponse: vi.fn(() => new Response(null, { status: 429 })),
}))
vi.mock('@/lib/game/worldUpdate/queue', () => ({ startWorldUpdate: vi.fn(), worldUpdateView: vi.fn() }))

import { getUser } from '@/lib/auth'
import { requireCampaignAdmin } from '@/lib/db/campaignAccess'
import { startWorldUpdate, worldUpdateView } from '@/lib/game/worldUpdate/queue'
import { checkRateLimit } from '@/lib/rateLimit'
import { GET, POST } from '../route'

const params = { params: { id: 'camp1' } }
const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/campaigns/camp1/world-update', { method, body: body === undefined ? undefined : JSON.stringify(body) })
const view = { missing: ['map' as const], prompt: true, retry: false, job: null }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUser).mockResolvedValue({ userId: 'admin1' } as any)
  vi.mocked(requireCampaignAdmin).mockResolvedValue({ membership: { role: 'ADMIN' } } as any)
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as any)
  vi.mocked(worldUpdateView).mockResolvedValue(view)
  vi.mocked(startWorldUpdate).mockResolvedValue('started')
})

describe.each([['GET', GET], ['POST', POST]] as const)('%s', (method, handler) => {
  it('turns away anyone who is not signed in or not an admin', async () => {
    vi.mocked(getUser).mockResolvedValueOnce(null)
    expect((await handler(req(method), params)).status).toBe(401)
    vi.mocked(requireCampaignAdmin).mockResolvedValueOnce({ response: new Response(null, { status: 403 }) } as any)
    expect((await handler(req(method), params)).status).toBe(403)
    expect(worldUpdateView).not.toHaveBeenCalled()
    expect(startWorldUpdate).not.toHaveBeenCalled()
  })
})

describe('GET', () => {
  it('says what is missing', async () => {
    expect(await (await GET(req('GET'), params)).json()).toEqual(view)
  })
})

describe('POST', () => {
  it('is rate limited', async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false } as any)
    expect((await POST(req('POST'), params)).status).toBe(429)
    expect(startWorldUpdate).not.toHaveBeenCalled()
  })
  it('starts an update, or retries what failed', async () => {
    expect((await POST(req('POST'), params)).status).toBe(202)
    expect(startWorldUpdate).toHaveBeenCalledWith('camp1', 'admin1', false)
    await POST(req('POST', { retry: true }), params)
    expect(startWorldUpdate).toHaveBeenCalledWith('camp1', 'admin1', true)
  })
  it('refuses while the world is still being built', async () => {
    vi.mocked(startWorldUpdate).mockResolvedValue('seeding')
    expect((await POST(req('POST'), params)).status).toBe(409)
  })
})
