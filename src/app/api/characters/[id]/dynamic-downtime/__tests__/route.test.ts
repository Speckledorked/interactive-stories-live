// src/app/api/characters/[id]/dynamic-downtime/__tests__/route.test.ts
// #135 (cont.) — the dynamic downtime route had no test coverage: the
// auth gate, moderation blocking a flagged activity description before
// it ever reaches the AI, and the rate limit on the AI-calling POST were all unverified.
//
// Follow-up: GET/POST previously verified only that the caller was
// authenticated, never that they owned `characterId` — any authenticated
// user could read or create dynamic activities for any character. Now gated by requireCharacterOwner; see the
// "rejects a character that belongs to someone else" cases below.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ verifyAuth: vi.fn() }))
vi.mock('@/lib/db/characterAccess', () => ({ requireCharacterOwner: vi.fn() }))
vi.mock('@/lib/rateLimit', () => ({
  AI_ACTION_LIMIT: { bucket: 'ai-action', limit: 20, windowSeconds: 60 },
  checkRateLimit: vi.fn(),
  rateLimitExceededResponse: vi.fn(),
}))
vi.mock('@/lib/ai/moderation', () => ({ moderatePlayerText: vi.fn() }))
vi.mock('@/lib/downtime/ai-downtime-service', () => ({
  AIDrivenDowntimeService: { createDynamicActivity: vi.fn() },
  DowntimeError: class DowntimeError extends Error {},
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { downtimeActivity: { findMany: vi.fn() } },
}))

import { verifyAuth } from '@/lib/auth'
import { requireCharacterOwner } from '@/lib/db/characterAccess'
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { AIDrivenDowntimeService, DowntimeError } from '@/lib/downtime/ai-downtime-service'
import { prisma } from '@/lib/prisma'
import { GET, POST } from '../route'

const db = prisma as any

function getRequest(query = '') {
  return new NextRequest(`http://localhost/api/characters/char1/dynamic-downtime${query}`)
}

function postRequest(body: unknown) {
  return new NextRequest('http://localhost/api/characters/char1/dynamic-downtime', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(verifyAuth as any).mockResolvedValue({ userId: 'player1' })
  ;(requireCharacterOwner as any).mockResolvedValue({ character: { id: 'char1', userId: 'player1' } })
  ;(checkRateLimit as any).mockResolvedValue({ allowed: true })
  ;(moderatePlayerText as any).mockResolvedValue({ flagged: false })
  db.downtimeActivity.findMany.mockResolvedValue([])
})

describe('GET', () => {
  it('rejects an unauthenticated request', async () => {
    ;(verifyAuth as any).mockResolvedValue(null)
    const response = await GET(getRequest(), { params: { id: 'char1' } })
    expect(response.status).toBe(401)
  })

  it('rejects a character that belongs to someone else', async () => {
    ;(requireCharacterOwner as any).mockResolvedValue({ response: new Response(null, { status: 403 }) })
    const response = await GET(getRequest(), { params: { id: 'char1' } })
    expect(response.status).toBe(403)
    expect(db.downtimeActivity.findMany).not.toHaveBeenCalled()
  })

  it('excludes completed activities by default', async () => {
    await GET(getRequest(), { params: { id: 'char1' } })
    expect(db.downtimeActivity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { characterId: 'char1', status: { not: 'COMPLETED' } },
    }))
  })

  it('keeps back days that have not come yet, and what each answer is still wanted for', async () => {
    const event = (over: object) => ({ id: 'e', dayNumber: 1, eventText: 'Hald hands you the tongs.', choices: null, response: null, outcome: null, respondedAt: null, ...over })
    db.downtimeActivity.findMany.mockResolvedValue([{
      id: 'a1', description: 'I learn to forge', summary: 'Learning to forge', status: 'ACTIVE', currentDay: 2, estimatedDays: 9, costs: null, finalOutcome: null,
      events: [event({ id: 'e1' }), event({ id: 'e2', dayNumber: 2, choices: { asked: true } }), event({ id: 'e3', dayNumber: 7 })],
    }])
    const [activity] = await (await GET(getRequest(), { params: { id: 'char1' } })).json()
    expect(activity.events.map((e: any) => [e.id, e.needsAnswer])).toEqual([['e1', false], ['e2', true]])
  })

  it('includes completed activities when requested', async () => {
    await GET(getRequest('?includeCompleted=true'), { params: { id: 'char1' } })
    expect(db.downtimeActivity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { characterId: 'char1' },
    }))
  })
})

describe('POST', () => {
  it('rejects an unauthenticated request', async () => {
    ;(verifyAuth as any).mockResolvedValue(null)
    const response = await POST(postRequest({ description: 'Go fishing' }), { params: { id: 'char1' } })
    expect(response.status).toBe(401)
  })

  it('rejects an empty description', async () => {
    const response = await POST(postRequest({ description: '' }), { params: { id: 'char1' } })
    expect(response.status).toBe(400)
  })

  it('rejects a character that belongs to someone else, before rate limit or moderation', async () => {
    ;(requireCharacterOwner as any).mockResolvedValue({ response: new Response(null, { status: 403 }) })
    const response = await POST(postRequest({ description: 'Go fishing' }), { params: { id: 'char1' } })
    expect(response.status).toBe(403)
    expect(checkRateLimit).not.toHaveBeenCalled()
    expect(AIDrivenDowntimeService.createDynamicActivity).not.toHaveBeenCalled()
  })

  it('is rate limited before ever calling moderation', async () => {
    ;(checkRateLimit as any).mockResolvedValue({ allowed: false })
    ;(rateLimitExceededResponse as any).mockReturnValue(new Response(null, { status: 429 }))
    const response = await POST(postRequest({ description: 'Go fishing' }), { params: { id: 'char1' } })
    expect(response.status).toBe(429)
    expect(moderatePlayerText).not.toHaveBeenCalled()
  })

  it('blocks a flagged description before it reaches the AI', async () => {
    ;(moderatePlayerText as any).mockResolvedValue({ flagged: true, categories: ['violence'] })
    const response = await POST(postRequest({ description: 'bad text' }), { params: { id: 'char1' } })
    expect(response.status).toBe(400)
    expect(AIDrivenDowntimeService.createDynamicActivity).not.toHaveBeenCalled()
  })

  // #274: a moderation outage must fail closed, not silently let the
  // description through as if it had been checked and found clean.
  it('#274: fails closed with a 503 when the moderation check itself is unavailable', async () => {
    ;(moderatePlayerText as any).mockResolvedValue({ flagged: true, categories: [], unavailable: true })
    const response = await POST(postRequest({ description: 'anything' }), { params: { id: 'char1' } })
    expect(response.status).toBe(503)
    expect(AIDrivenDowntimeService.createDynamicActivity).not.toHaveBeenCalled()
  })

  it('creates the activity for clean input', async () => {
    ;(AIDrivenDowntimeService.createDynamicActivity as any).mockResolvedValue({ id: 'a1' })
    const response = await POST(postRequest({ description: 'Go fishing' }), { params: { id: 'char1' } })
    const body = await response.json()
    expect(response.status).toBe(201)
    expect(body).toEqual({ success: true, activity: { id: 'a1' } })
  })

  it('says why something cannot be done, and nothing about anything else that goes wrong', async () => {
    const create = AIDrivenDowntimeService.createDynamicActivity as any
    create.mockRejectedValueOnce(new DowntimeError('The guard is not training anybody during a siege.'))
    const refused = await POST(postRequest({ description: 'I train with the guard' }), { params: { id: 'char1' } })
    expect([refused.status, (await refused.json()).error]).toEqual([400, 'The guard is not training anybody during a siege.'])
    create.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    const broken = await POST(postRequest({ description: 'I train with the guard' }), { params: { id: 'char1' } })
    expect(broken.status).toBe(500)
    expect((await broken.json()).error).not.toContain('ECONN')
  })
})
