// src/lib/ai/__tests__/client.test.ts
//
// #116: multi-model fallback chain — each model in narrationChain() gets one
// attempt; an already-open circuit breaker skips the first. Without a gateway
// key the chain is FLAGSHIP then EFFICIENT.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    worldMeta: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
    },
    aICostEntry: { create: vi.fn().mockResolvedValue({}) },
  },
}))

import { callAIGM } from '../client'
import { OutOfCreditError, forgetCredit } from '../providerCredit'
import type { AIGMRequest } from '../client'
import { circuitBreakerManager } from '../circuit-breaker'
import { AI_MODELS } from '../models'

function jsonResponse(content: object, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () =>
      ok
        ? { choices: [{ message: { content: JSON.stringify(content) } }], usage: {} }
        : { error: 'boom' },
  }
}

const validContent = { scene_text: 'A'.repeat(60), time_passage: { hours: 0 }, world_updates: {} }

function makeRequest(): AIGMRequest {
  return {
    campaign_universe: 'Test',
    ai_system_prompt: 'Be a good GM.',
    world_summary: {
      turn_number: 1,
      in_game_date: 'Day 1',
      characters: [],
      npcs: [],
      factions: [],
      clocks: [],
      recent_timeline_events: [],
    },
    current_scene_intro: 'It begins.',
    player_actions: [],
  } as unknown as AIGMRequest
}

describe('callAIGM — multi-model fallback (#116)', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('serves from FLAGSHIP on a normal successful call — no fallback attempted', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validContent))
    vi.stubGlobal('fetch', fetchMock)

    const result = await callAIGM(makeRequest(), 'campaign-flagship-ok')

    expect(result.scene_text).toContain('AAA')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.model).toBe(AI_MODELS.FLAGSHIP)
  })

  it('falls back to EFFICIENT once when the FLAGSHIP attempt hard-fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, false)) // FLAGSHIP: hard failure
      .mockResolvedValueOnce(jsonResponse(validContent)) // EFFICIENT: succeeds
    vi.stubGlobal('fetch', fetchMock)

    const result = await callAIGM(makeRequest(), 'campaign-fallback-ok')

    expect(result.scene_text).toContain('AAA')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string)
    expect(firstBody.model).toBe(AI_MODELS.FLAGSHIP)
    expect(secondBody.model).toBe(AI_MODELS.EFFICIENT)
  })

  it('gives up on a model that stalls, but lets the last one take its time', async () => {
    const limits = vi.spyOn(AbortSignal, 'timeout')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError')).mockResolvedValueOnce(jsonResponse(validContent)))
    const result = await callAIGM(makeRequest(), 'campaign-stalled')
    expect(result.scene_text).toBe(validContent.scene_text)
    expect(limits.mock.calls.map(([ms]) => ms)).toEqual([60_000, 180_000])
    limits.mockRestore()
  })

  it('surfaces the error when both FLAGSHIP and the EFFICIENT fallback fail', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, false))
    vi.stubGlobal('fetch', fetchMock)

    await expect(callAIGM(makeRequest(), 'campaign-both-fail')).rejects.toThrow()
    // Exactly one primary attempt and exactly one fallback attempt — never
    // chained further than that.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('tries the backup narrator before the background model on the gateway', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gw')
    const tried: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      tried.push(JSON.parse(init.body as string).model)
      return tried.length < 3
        ? new Response('down', { status: 500 })
        : new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(validContent) } }] }))
    }))

    await callAIGM(makeRequest(), 'campaign-three-tier')
    expect(tried).toEqual([AI_MODELS.FLAGSHIP, AI_MODELS.BACKUP, AI_MODELS.EFFICIENT])
    expect(new Set(tried).size).toBe(3)
  })

  // #287: AI_DEBUG_MODE dumps the full raw prompt (including GM-only
  // world-summary context) to server logs — a dangerous, dev-only switch.
  // A misconfigured/leaked production env value must not be able to
  // enable it, so this is gated on NODE_ENV in addition to the flag.
  it('stops at the first refusal for want of credit, and holds it against no model', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false, status: 403, json: async () => ({ error: { type: 'customer_verification_required' } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    for (let i = 0; i < 4; i++) {
      await expect(callAIGM(makeRequest(), 'campaign-no-credit')).rejects.toBeInstanceOf(OutOfCreditError)
    }
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(circuitBreakerManager.getBreaker('campaign-no-credit').canAttempt()).toBe(true)
    forgetCredit()
  })

  describe('debug mode logging (#287)', () => {
    let consoleLogSpy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    })

    afterEach(() => {
      consoleLogSpy.mockRestore()
    })

    it('dumps the raw prompt/response when debugMode is on outside production', async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validContent))
      vi.stubGlobal('fetch', fetchMock)

      await callAIGM(makeRequest(), 'campaign-debug-dev', undefined, { debugMode: true })

      const logged = consoleLogSpy.mock.calls.map((call: unknown[]) => call[0])
      expect(logged).toContain('🐛 DEBUG MODE - Raw AI Data:')
    })

    it('never dumps the raw prompt/response when NODE_ENV is production, even with debugMode on', async () => {
      vi.stubEnv('NODE_ENV', 'production')
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validContent))
      vi.stubGlobal('fetch', fetchMock)

      await callAIGM(makeRequest(), 'campaign-debug-prod', undefined, { debugMode: true })

      const logged = consoleLogSpy.mock.calls.map((call: unknown[]) => call[0])
      expect(logged).not.toContain('🐛 DEBUG MODE - Raw AI Data:')
    })

    it('does not dump when debugMode is off, regardless of NODE_ENV', async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validContent))
      vi.stubGlobal('fetch', fetchMock)

      await callAIGM(makeRequest(), 'campaign-debug-off')

      const logged = consoleLogSpy.mock.calls.map((call: unknown[]) => call[0])
      expect(logged).not.toContain('🐛 DEBUG MODE - Raw AI Data:')
    })
  })

  it('skips straight to the EFFICIENT fallback when the circuit breaker is already open', async () => {
    const campaignId = 'campaign-circuit-open'
    const breaker = circuitBreakerManager.getBreaker(campaignId)
    // Default failureThreshold is 3 — force it open before this call.
    breaker.recordFailure(new Error('prior failure 1'))
    breaker.recordFailure(new Error('prior failure 2'))
    breaker.recordFailure(new Error('prior failure 3'))
    expect(breaker.canAttempt()).toBe(false)

    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validContent))
    vi.stubGlobal('fetch', fetchMock)

    const result = await callAIGM(makeRequest(), campaignId)

    expect(result.scene_text).toContain('AAA')
    // Only the fallback attempt ran — FLAGSHIP was never tried while the
    // circuit was open.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.model).toBe(AI_MODELS.EFFICIENT)
  })
})
