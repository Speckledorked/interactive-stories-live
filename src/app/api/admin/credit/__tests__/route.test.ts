import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/auth/platformAdmin', () => ({ isPlatformAdminEmail: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: vi.fn() } } }))
vi.mock('@/lib/payment/service', () => ({ addFunds: vi.fn(), formatCurrency: (c: number) => `$${c / 100}` }))

import { getUser } from '@/lib/auth'
import { isPlatformAdminEmail } from '@/lib/auth/platformAdmin'
import { prisma } from '@/lib/prisma'
import { addFunds } from '@/lib/payment/service'
import { POST } from '../route'

const give = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/admin/credit', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'owner', email: 'owner@example.com' })
  ;(isPlatformAdminEmail as any).mockReturnValue(true)
  ;(prisma as any).user.findUnique.mockResolvedValue({ id: 'player' })
  ;(addFunds as any).mockResolvedValue({ success: true, newBalance: 1100 })
})

describe('POST /api/admin/credit', () => {
  it('adds exactly what was given to the player named', async () => {
    const response = await give({ userId: 'player', dollars: 10 })
    expect(addFunds).toHaveBeenCalledWith('player', 1000, 'A gift from MythOS')
    expect(await response.json()).toEqual({ balanceCents: 1100 })
  })

  it('refuses anyone who does not run the site, and writes nothing', async () => {
    ;(isPlatformAdminEmail as any).mockReturnValue(false)
    expect((await give({ userId: 'player', dollars: 10 })).status).toBe(403)
    ;(getUser as any).mockResolvedValue(null)
    expect((await give({ userId: 'player', dollars: 10 })).status).toBe(401)
    expect(addFunds).not.toHaveBeenCalled()
  })

  it.each([0, -5, 100.01, '10', null, 0.001])('refuses an amount of %j', async (dollars) => {
    expect((await give({ userId: 'player', dollars })).status).toBe(400)
    expect(addFunds).not.toHaveBeenCalled()
  })

  it('404s for a player who does not exist', async () => {
    ;(prisma as any).user.findUnique.mockResolvedValue(null)
    expect((await give({ userId: 'nobody', dollars: 5 })).status).toBe(404)
    expect(addFunds).not.toHaveBeenCalled()
  })
})
