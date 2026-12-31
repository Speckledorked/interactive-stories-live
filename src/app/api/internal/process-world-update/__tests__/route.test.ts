import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/game/worldUpdate/queue', () => ({ processWorldUpdate: vi.fn(), sweepGloballyStuckWorldUpdates: vi.fn() }))
vi.mock('@/lib/game/resolutionQueue', () => ({ internalJobSecret: vi.fn(() => 'internal-secret') }))

import { processWorldUpdate, sweepGloballyStuckWorldUpdates } from '@/lib/game/worldUpdate/queue'
import { POST } from '../route'

const req = (body: unknown, secret = 'internal-secret') => new NextRequest('http://localhost/api/internal/process-world-update', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-internal-secret': secret }, body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(processWorldUpdate).mockResolvedValue('continued')
})

describe('POST', () => {
  it('rejects the wrong secret', async () => {
    expect((await POST(req({ jobId: 'job1' }, 'wrong'))).status).toBe(403)
    expect(processWorldUpdate).not.toHaveBeenCalled()
  })
  it('requires jobId', async () => {
    expect((await POST(req({}))).status).toBe(400)
    expect(processWorldUpdate).not.toHaveBeenCalled()
  })
  it('does a step and sweeps for stuck updates', async () => {
    const response = await POST(req({ jobId: 'job1' }))
    expect(await response.json()).toEqual({ status: 'continued' })
    expect(processWorldUpdate).toHaveBeenCalledWith('job1')
    expect(sweepGloballyStuckWorldUpdates).toHaveBeenCalled()
  })
})
