import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/game/portraits', () => ({ generatePortrait: vi.fn() }))
vi.mock('@/lib/game/resolutionQueue', () => ({ internalJobSecret: () => 'secret' }))

import { NextRequest } from 'next/server'
import { generatePortrait } from '@/lib/game/portraits'
import { POST } from '../route'

const post = (body: unknown, secret?: string) =>
  POST(new NextRequest('http://x/api', {
    method: 'POST',
    headers: secret ? { 'x-internal-secret': secret } : {},
    body: JSON.stringify(body),
  }))

beforeEach(() => vi.clearAllMocks())

describe('generate-portrait worker', () => {
  it('refuses a caller without the shared secret', async () => {
    expect((await post({ kind: 'npc', id: 'n1' })).status).toBe(403)
    expect((await post({ kind: 'npc', id: 'n1' }, 'wrong')).status).toBe(403)
    expect(generatePortrait).not.toHaveBeenCalled()
  })

  it('refuses an unknown kind', async () => {
    expect((await post({ kind: 'faction', id: 'f1' }, 'secret')).status).toBe(400)
    expect(generatePortrait).not.toHaveBeenCalled()
  })

  it('paints the one it was asked for', async () => {
    expect((await post({ kind: 'npc', id: 'n1' }, 'secret')).status).toBe(200)
    expect(generatePortrait).toHaveBeenCalledWith('npc', 'n1')
  })
})
