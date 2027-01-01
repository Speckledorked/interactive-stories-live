import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chatApiKey, chatCompletionsUrl, toGatewayPayload, unwrapJson } from '../provider'
import { AI_MODELS } from '../models'
import { AI_PRICING } from '../cost-tracker'
import { openaiFetch } from '../openaiCompat'

const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/chat/completions'
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'openai-key')
  vi.stubEnv('AI_GATEWAY_API_KEY', '')
  vi.stubEnv('AI_MODEL_FLAGSHIP', '')
  vi.stubEnv('AI_MODEL_BACKUP', '')
  vi.stubEnv('AI_MODEL_EFFICIENT', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('provider selection', () => {
  it('stays on OpenAI until a gateway key is set', () => {
    expect(chatApiKey()).toBe('openai-key')
    expect(chatCompletionsUrl()).toBe(OPENAI_URL)
    expect(AI_MODELS.FLAGSHIP).toBe('gpt-5.4')
  })

  it('moves key, URL and models together', () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gw-key')
    expect(chatApiKey()).toBe('gw-key')
    expect(chatCompletionsUrl()).toBe(GATEWAY_URL)
    expect(AI_MODELS.FLAGSHIP).toMatch(/\//)
    expect(AI_MODELS.EFFICIENT).toMatch(/\//)
  })

  it('has a real price for each default gateway model', () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gw-key')
    expect(AI_PRICING[AI_MODELS.FLAGSHIP]).toBeDefined()
    expect(AI_PRICING[AI_MODELS.BACKUP]).toBeDefined()
    expect(AI_PRICING[AI_MODELS.EFFICIENT]).toBeDefined()
  })

  it('lets the environment override a tier', () => {
    vi.stubEnv('AI_MODEL_FLAGSHIP', 'zai/glm-5.4')
    expect(AI_MODELS.FLAGSHIP).toBe('zai/glm-5.4')
    expect(AI_MODELS.EFFICIENT).toBe('gpt-5.4-mini')
  })
})

describe('toGatewayPayload', () => {
  it('gives a reasoning model headroom and keeps its temperature', () => {
    const out = toGatewayPayload({ model: 'moonshotai/kimi-k3.1-pro', max_tokens: 4000, temperature: 0.7 })
    expect(out).toMatchObject({ reasoning: { effort: 'low' }, max_tokens: 8000, temperature: 0.7 })
  })

  it('drops temperature for Claude, and adds no headroom when reasoning is off', () => {
    const out = toGatewayPayload({ model: 'anthropic/claude-haiku-5.5', max_tokens: 500, temperature: 0 })
    expect(out).toMatchObject({ reasoning: { effort: 'none' }, max_tokens: 500 })
    expect(out).not.toHaveProperty('temperature')
  })

  it('leaves room to finish a JSON answer even when the model does not reason', () => {
    const model = 'anthropic/claude-haiku-5.5'
    expect(toGatewayPayload({ model, max_tokens: 500 }).max_tokens).toBe(500)
    expect(toGatewayPayload({ model, max_tokens: 500, response_format: { type: 'json_object' } }).max_tokens).toBe(4500)
  })

  it('translates cache parameters and always refuses training hosts', () => {
    const out = toGatewayPayload({ model: 'x/y', prompt_cache_key: 'c', prompt_cache_retention: '24h' })
    expect(out).not.toHaveProperty('prompt_cache_key')
    expect(out).not.toHaveProperty('prompt_cache_retention')
    expect(out.providerOptions.gateway).toEqual({ disallowPromptTraining: true, caching: 'auto' })
    expect(toGatewayPayload({ model: 'x/y' }).providerOptions.gateway).toEqual({ disallowPromptTraining: true })
  })

  it('keeps the storyteller on a host that remembers the rules between turns', () => {
    expect(toGatewayPayload({ model: 'moonshotai/kimi-k3.1-pro' }).providerOptions.gateway.order[0]).toBe('baseten')
    expect(toGatewayPayload({ model: 'moonshotai/kimi-k3.1-pro' }, true).providerOptions.gateway.order.slice(0, 2)).toEqual(['token-pass', 'baseten'])
  })
})

describe('unwrapJson', () => {
  it('unwraps a fence, and preamble only when JSON was requested', () => {
    expect(unwrapJson('```json\n{"a":1}\n```', false)).toBe('{"a":1}')
    expect(unwrapJson('Here you go: {"a":1}', true)).toBe('{"a":1}')
    expect(unwrapJson('Here you go: {"a":1}', false)).toBe('Here you go: {"a":1}')
  })

  it('drops a stray closing brace after a complete object', () => {
    expect(unwrapJson('{"a":{"b":1}}}', true)).toBe('{"a":{"b":1}}')
  })

  it('leaves prose and truncated JSON alone', () => {
    expect(unwrapJson('The tide turns.', true)).toBe('The tide turns.')
    expect(unwrapJson('```json\n{"a":\n```', true)).toBe('```json\n{"a":\n```')
  })
})

describe('openaiFetch', () => {
  const init = (body: object) => ({ method: 'POST', body: JSON.stringify(body) })
  const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 3 } }))

  it('leaves an OpenAI request untouched', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply('hi'))
    vi.stubGlobal('fetch', fetchMock)
    const request = init({ model: 'gpt-5.4', max_tokens: 10, prompt_cache_key: 'c' })
    await openaiFetch(OPENAI_URL, request)
    expect(fetchMock.mock.calls[0][1].body).toBe(request.body)
  })

  it('adapts a gateway request and unwraps the reply, keeping usage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply('```json\n{"a":1}\n```'))
    vi.stubGlobal('fetch', fetchMock)
    const response = await openaiFetch(GATEWAY_URL, init({ model: 'zai/glm-5.4', max_tokens: 10 }))
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).max_tokens).toBe(4010)
    const data = await response.json()
    expect(data.choices[0].message.content).toBe('{"a":1}')
    expect(data.usage.prompt_tokens).toBe(3)
  })

  it('retries without response_format when the gateway rejects it', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('response_format is not supported', { status: 400 }))
      .mockResolvedValueOnce(reply('{"a":1}'))
    vi.stubGlobal('fetch', fetchMock)
    const response = await openaiFetch(GATEWAY_URL, init({ model: 'x/y', response_format: { type: 'json_object' } }))
    expect(response.ok).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty('response_format')
  })

  it('returns gateway errors for the caller to handle', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no credit', { status: 402 })))
    const response = await openaiFetch(GATEWAY_URL, init({ model: 'x/y' }))
    expect(response.status).toBe(402)
  })
})
