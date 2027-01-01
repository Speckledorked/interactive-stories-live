import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', async (original) => ({ ...(await original<object>()), requireAuth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { campaignMembership: { findUnique: vi.fn() } } }))
vi.mock('@/lib/game/deletedCharacters', () => ({ bringBack: vi.fn(), deletedCharacters: vi.fn(async () => []) }))

import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { bringBack, deletedCharacters } from '@/lib/game/deletedCharacters'
import { GET, POST } from '../route'

const at = { params: { id: 'c1' } }
const role = (r: string | null) => (prisma.campaignMembership.findUnique as any).mockResolvedValue(r && { role: r })
const ask = (body?: unknown) => new NextRequest('http://localhost/x', body ? { method: 'POST', body: JSON.stringify(body) } : {})

beforeEach(() => {
  vi.clearAllMocks()
  ;(requireAuth as any).mockResolvedValue({ userId: 'u1' })
  role('PLAYER')
})

describe('deleted characters', () => {
  it('turns away somebody who is not signed in', async () => {
    ;(requireAuth as any).mockRejectedValue(new Error('Unauthorized'))
    expect((await GET(ask(), at)).status).toBe(401)
    expect((await POST(ask({ characterId: 'k' }), at)).status).toBe(401)
  })

  it('turns away somebody outside the campaign', async () => {
    role(null)
    expect((await GET(ask(), at)).status).toBe(403)
    expect((await POST(ask({ characterId: 'k' }), at)).status).toBe(403)
    expect(bringBack).not.toHaveBeenCalled()
  })

  it('asks as a player or as whoever runs the campaign', async () => {
    await GET(ask(), at)
    expect(deletedCharacters).toHaveBeenLastCalledWith('c1', { userId: 'u1', runsIt: false })
    role('ADMIN')
    await GET(ask(), at)
    expect(deletedCharacters).toHaveBeenLastCalledWith('c1', { userId: 'u1', runsIt: true })
  })

  it('brings one back, or says there is nobody', async () => {
    ;(bringBack as any).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect((await POST(ask({ characterId: 'k' }), at)).status).toBe(200)
    expect(bringBack).toHaveBeenCalledWith('c1', 'k', { userId: 'u1', runsIt: false })
    expect((await POST(ask({ characterId: 'k' }), at)).status).toBe(404)
    expect((await POST(ask({ characterId: 7 }), at)).status).toBe(400)
    expect(bringBack).toHaveBeenCalledTimes(2)
  })
})
