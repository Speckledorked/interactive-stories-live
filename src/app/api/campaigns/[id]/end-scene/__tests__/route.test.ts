// src/app/api/campaigns/[id]/end-scene/__tests__/route.test.ts
// Who may end a scene, and what happens when they do: it closes at once if
// nobody is waiting for an answer, and otherwise once its last turn is told
// (#636). That second half is in sceneEnding.liveDb.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ requireAuth: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: { scene: { findUnique: vi.fn() } },
}))
vi.mock('@/lib/rateLimit', () => ({
  AI_ACTION_LIMIT: { bucket: 'ai-action', limit: 20, windowSeconds: 60 },
  checkRateLimit: vi.fn(),
  rateLimitExceededResponse: vi.fn(),
}))
vi.mock('@/lib/game/resolutionBilling', () => ({
  preflightSceneBilling: vi.fn(),
  chargeForSceneResolution: vi.fn(),
}))
vi.mock('@/lib/game/resolutionQueue', () => ({ enqueueSceneResolution: vi.fn() }))
vi.mock('@/lib/game/sceneEnding', () => ({ endScene: vi.fn() }))

vi.mock('@/lib/ai/providerCredit', async (original) => ({
  ...(await original<object>()),
  outOfCredit: vi.fn().mockResolvedValue(false),
}))

import { outOfCredit } from '@/lib/ai/providerCredit'
import { requireAuth } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { preflightSceneBilling, chargeForSceneResolution } from '@/lib/game/resolutionBilling'
import { enqueueSceneResolution } from '@/lib/game/resolutionQueue'
import { endScene } from '@/lib/game/sceneEnding'
import { POST } from '../route'

const db = prisma as any

function req(body: unknown) {
  return new NextRequest('http://localhost/api/campaigns/camp1/end-scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(requireAuth as any).mockResolvedValue({ userId: 'player1' })
  ;(checkRateLimit as any).mockResolvedValue({ allowed: true })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  ;(preflightSceneBilling as any).mockResolvedValue({ ok: true })
  ;(chargeForSceneResolution as any).mockResolvedValue({ ok: true })
  ;(endScene as any).mockResolvedValue(true)
})

describe('POST', () => {
  it('rejects an unauthenticated request', async () => {
    ;(requireAuth as any).mockRejectedValue(new Error('Unauthorized'))
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(401)
  })

  it('is rate limited before touching the DB', async () => {
    ;(checkRateLimit as any).mockResolvedValue({ allowed: false, retryAfterSeconds: 5 })
    ;(rateLimitExceededResponse as any).mockReturnValue(new Response(null, { status: 429 }))
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(429)
    expect(db.scene.findUnique).not.toHaveBeenCalled()
  })

  it('rejects a non-member', async () => {
    ;(getCampaignMembership as any).mockResolvedValue(null)
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(403)
  })

  it('404s when the scene does not exist or belongs to a different campaign', async () => {
    db.scene.findUnique.mockResolvedValue({ id: 'scene1', campaignId: 'other-camp', playerActions: [] })
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(404)
  })

  it('rejects ending an already-resolved scene', async () => {
    db.scene.findUnique.mockResolvedValue({ id: 'scene1', campaignId: 'camp1', status: 'RESOLVED', playerActions: [] })
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(400)
    expect(endScene).not.toHaveBeenCalled()
  })

  const scene = (over: object = {}) => db.scene.findUnique.mockResolvedValue({
    id: 'scene1', campaignId: 'camp1', status: 'AWAITING_ACTIONS', isPaused: false, sceneNumber: 3, playerActions: [], ...over,
  })
  const acted = { playerActions: [{ id: 'a0', status: 'resolved' }, { id: 'a1', status: 'pending' }] }
  const end = () => POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })

  it('closes at once when everything done in it has been answered', async () => {
    scene({ playerActions: [{ id: 'a0', status: 'resolved' }] })
    const response = await end()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ended: true })
    expect(endScene).toHaveBeenCalledWith('camp1', 'scene1')
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
  })

  it('costs nothing to close, so an empty balance or a lack of credit does not stop it', async () => {
    scene()
    ;(preflightSceneBilling as any).mockResolvedValue({ ok: false })
    expect((await end()).status).toBe(200)
  })

  it.each([['somebody waits for an answer', acted], ['a turn is being told', { status: 'RESOLVING' }]])(
    'leaves the last turn to the queue when %s', async (_, over) => {
      scene(over)
      const response = await end()
      expect(response.status).toBe(202)
      expect(await response.json()).toMatchObject({ ended: false })
      expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1', { force: true, ending: true })
      expect(endScene).not.toHaveBeenCalled()
    })

  it('does the same when somebody acts just as it closes', async () => {
    scene()
    ;(endScene as any).mockResolvedValue(false)
    expect((await end()).status).toBe(202)
    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1', { force: true, ending: true })
  })

  it('closes a scene paused for a safety check-in without another turn of it', async () => {
    scene({ ...acted, isPaused: true })
    expect((await end()).status).toBe(200)
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
  })

  it('refuses a last turn that cannot be paid for, or told, and leaves the scene open', async () => {
    scene(acted)
    ;(preflightSceneBilling as any).mockResolvedValueOnce({ ok: false, error: 'Insufficient balance' })
    expect((await end()).status).toBe(402)
    ;(outOfCredit as any).mockResolvedValueOnce(true)
    expect((await end()).status).toBe(503)
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
    expect(endScene).not.toHaveBeenCalled()
  })

  it('still succeeds even when the metered charge fails (best-effort)', async () => {
    db.scene.findUnique.mockResolvedValue({ id: 'scene1', campaignId: 'camp1', status: 'AWAITING_ACTIONS', playerActions: [], sceneNumber: 3 })
    ;(chargeForSceneResolution as any).mockResolvedValue({ ok: false, error: 'balance ran out' })

    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })

    expect(response.status).toBe(200)
  })

  it('returns 500 on an unexpected error', async () => {
    db.scene.findUnique.mockRejectedValue(new Error('db down'))
    const response = await POST(req({ sceneId: 'scene1' }), { params: { id: 'camp1' } })
    expect(response.status).toBe(500)
  })
})
