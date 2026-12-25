// Where a browser crash goes. Unauthenticated by necessity — the session
// may be precisely what broke — so the interesting cases are the ones
// about what it refuses to pass on, not the happy path.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/monitoring', () => ({ reportError: vi.fn() }))

import { reportError } from '@/lib/monitoring'
import { POST } from '../route'

const report = reportError as unknown as ReturnType<typeof vi.fn>

function request(body: unknown): never {
  return { json: async () => body } as never
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /api/client-errors', () => {
  it('reports a crash with its route and digest', async () => {
    const response = await POST(
      request({ message: 'Cannot read properties of null', path: '/campaigns/abc/story', digest: 'd1' })
    )

    expect(response.status).toBe(200)
    expect(report).toHaveBeenCalledTimes(1)
    const [context, error, extra] = report.mock.calls[0]
    expect(context).toBe('client-crash')
    expect((error as Error).message).toBe('Cannot read properties of null')
    expect(extra.path).toBe('/campaigns/abc/story')
    expect(extra.digest).toBe('d1')
  })

  it('refuses a body with no message rather than reporting an empty crash', async () => {
    for (const body of [null, {}, { message: '' }, { message: 42 }, 'nonsense']) {
      const response = await POST(request(body))
      expect(response.status).toBe(400)
    }
    expect(report).not.toHaveBeenCalled()
  })

  it('caps every field, so a render loop cannot post a novel', async () => {
    await POST(
      request({
        message: 'x'.repeat(5000),
        stack: 'y'.repeat(50000),
        path: 'z'.repeat(5000),
      })
    )

    const [, error, extra] = report.mock.calls[0]
    expect((error as Error).message.length).toBe(500)
    expect(extra.stack.length).toBe(4000)
    expect(extra.path.length).toBe(200)
  })

  it('never fails loudly when recording fails', async () => {
    // A failure to record a crash must not become a second crash on top
    // of the one the player is already looking at.
    report.mockRejectedValueOnce(new Error('webhook down'))
    const response = await POST(request({ message: 'boom' }))
    expect(response.status).toBe(204)
  })

  it('passes on nothing about the world beyond the crash itself', async () => {
    // A crash report is the thing most likely to be read by someone who
    // is not the player. It carries a message, a stack and a route — not
    // their campaign, their characters or the payload that failed.
    await POST(request({ message: 'boom', userId: 'u1', campaignId: 'c1', body: { secret: 'x' } }))

    const [, , extra] = report.mock.calls[0]
    expect(Object.keys(extra).sort()).toEqual(['digest', 'path', 'stack'])
    expect(JSON.stringify(extra)).not.toContain('u1')
    expect(JSON.stringify(extra)).not.toContain('c1')
    expect(JSON.stringify(extra)).not.toContain('secret')
  })
})
