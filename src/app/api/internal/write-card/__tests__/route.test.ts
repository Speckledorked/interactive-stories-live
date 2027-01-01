import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/game/takenCards', () => ({ replaceCard: vi.fn() }))
vi.mock('@/lib/game/resolutionQueue', () => ({ internalJobSecret: () => 'secret' }))

import { NextRequest } from 'next/server'
import { replaceCard } from '@/lib/game/takenCards'
import { POST } from '../route'

const post = (body: unknown, secret?: string) =>
  POST(new NextRequest('http://x/api', { method: 'POST', headers: secret ? { 'x-internal-secret': secret } : {}, body: JSON.stringify(body) }))

beforeEach(() => vi.clearAllMocks())

describe('write-card worker', () => {
  it('refuses a caller without the shared secret, or with no card', async () => {
    expect((await post({ cardId: 'a' })).status).toBe(403)
    expect((await post({ cardId: 'a' }, 'wrong')).status).toBe(403)
    expect((await post({}, 'secret')).status).toBe(400)
    expect(replaceCard).not.toHaveBeenCalled()
  })

  it('replaces the one it was asked for', async () => {
    expect((await post({ cardId: 'a' }, 'secret')).status).toBe(200)
    expect(replaceCard).toHaveBeenCalledWith('a')
  })
})
