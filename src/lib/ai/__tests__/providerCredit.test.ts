import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { creditLeft, outOfCredit, forgetCredit, noteCreditRefusal, isCreditRefusal } from '../providerCredit'

const answer = (body: unknown, ok = true) => {
  const fetchMock = vi.fn().mockResolvedValue({ ok, json: async () => body })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  forgetCredit()
  vi.stubEnv('AI_GATEWAY_API_KEY', 'test-key')
})
afterEach(() => {
  forgetCredit()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('creditLeft', () => {
  it('reads the balance the gateway reports, and remembers it', async () => {
    const fetchMock = answer({ balance: '4.25', total_used: '10' })
    expect(await creditLeft()).toBe(4.25)
    expect(await outOfCredit()).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('calls an overdrawn account out of credit', async () => {
    answer({ balance: '-0.056792608' })
    expect(await outOfCredit()).toBe(true)
  })

  it.each([[{}, true], [{ balance: null }, true], [{ balance: '' }, true], [{ balance: 'n/a' }, true], [{ balance: '0' }, false]])(
    'never stops play on an answer it cannot read: %j',
    async (body, ok) => {
      answer(body, ok)
      expect(await outOfCredit()).toBe(false)
    }
  )

  it('never stops play when the gateway does not answer, or is not in use', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await outOfCredit()).toBe(false)
    forgetCredit()
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    const fetchMock = answer({ balance: '-1' })
    expect(await outOfCredit()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('believes a refused call over a balance read earlier', async () => {
    answer({ balance: '0.01' })
    expect(await outOfCredit()).toBe(false)
    noteCreditRefusal()
    expect(await outOfCredit()).toBe(true)
  })
})

describe('isCreditRefusal', () => {
  it('knows the refusal the gateway really sends', () => {
    expect(isCreditRefusal(403, '{"error":{"message":"To use free AI Gateway credit, add a credit card","type":"customer_verification_required"}}')).toBe(true)
    expect(isCreditRefusal(402, '')).toBe(true)
  })
  it('leaves every other failure alone', () => {
    expect(isCreditRefusal(403, '{"error":{"message":"Model access denied"}}')).toBe(false)
    expect(isCreditRefusal(429, 'insufficient_quota')).toBe(false)
    expect(isCreditRefusal(500, 'add credit')).toBe(false)
  })
})
