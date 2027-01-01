import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ requireAuth: vi.fn() }))
vi.mock('@/lib/game/departures', () => ({ leaveCampaign: vi.fn() }))

import { requireAuth } from '@/lib/auth'
import { leaveCampaign } from '@/lib/game/departures'
import { POST } from '../route'

const post = (body?: unknown) =>
  POST(new NextRequest('http://localhost/api/campaigns/c1/leave', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }), { params: { id: 'c1' } })

beforeEach(() => {
  vi.clearAllMocks()
  ;(requireAuth as any).mockResolvedValue({ userId: 'me' })
  ;(leaveCampaign as any).mockResolvedValue('left')
})

describe('POST /leave', () => {
  it('only ever takes out whoever is asking', async () => {
    expect((await post({ userId: 'someone-else', successorId: 'u2' })).status).toBe(200)
    expect(leaveCampaign).toHaveBeenCalledWith('c1', 'me', 'u2')
  })
  it('works with no body and ignores a successor that is not an id', async () => {
    expect((await post()).status).toBe(200)
    await post({ successorId: { not: 'an id' } })
    expect((leaveCampaign as any).mock.calls).toEqual([['c1', 'me', undefined], ['c1', 'me', undefined]])
  })
  it.each([['not-a-member', 403], ['nobody-else', 409], ['needs-successor', 409], ['bad-successor', 400]])('refuses when %s', async (result, status) => {
    ;(leaveCampaign as any).mockResolvedValue(result)
    const response = await post({})
    expect(response.status).toBe(status)
    expect((await response.json()).error).toBeTruthy()
  })
})
