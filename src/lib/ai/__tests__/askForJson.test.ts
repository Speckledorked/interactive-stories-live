import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../chatCompletion', () => ({ callChatCompletion: vi.fn() }))
vi.mock('../provider', async (original) => ({ ...(await original<object>()), chatApiKey: vi.fn(() => 'k') }))
vi.mock('../cost-tracker', () => ({ estimateTokenCount: () => 7, recordAICost: vi.fn(async () => undefined) }))

import { askForJson } from '../askForJson'
import { callChatCompletion } from '../chatCompletion'
import { recordAICost } from '../cost-tracker'
import { AI_MODELS } from '../models'
import { chatApiKey } from '../provider'

const question = { campaignId: 'c', purpose: 'p', prompt: 'Which?', temperature: 0, maxTokens: 9 }
const says = (content: string) => vi.mocked(callChatCompletion).mockResolvedValueOnce({ ok: true, content, usage: {} })
const read = (a: any) => (typeof a?.x === 'number' ? a.x : null)

describe('askForJson', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined) })

  it('asks the cheap one once, and records what it cost', async () => {
    says('{"x": 0}')
    expect(await askForJson(question, read)).toBe(0)
    expect(callChatCompletion).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callChatCompletion).mock.calls[0][0]).toMatchObject({ model: AI_MODELS.EFFICIENT, systemPrompt: undefined })
    expect(recordAICost).toHaveBeenCalledWith(expect.objectContaining({ campaignId: 'c', requestType: 'p', inputTokens: 7 }))
  })

  it('goes on to the next when an answer fails or is no use, and pays for what answered', async () => {
    vi.mocked(callChatCompletion).mockResolvedValueOnce({ ok: false, status: 500 })
    says('{"x": 2}')
    expect(await askForJson({ ...question, models: ['BACKUP', 'EFFICIENT'] }, read)).toBe(2)
    expect(recordAICost).toHaveBeenCalledTimes(1)
    says('not json'); says('{}')
    expect(await askForJson({ ...question, models: ['BACKUP', 'EFFICIENT'] }, read)).toBeNull()
    expect(recordAICost).toHaveBeenCalledTimes(3)
  })

  it('asks nothing with nobody to ask', async () => {
    vi.mocked(chatApiKey).mockReturnValueOnce(undefined as never)
    expect(await askForJson(question, read)).toBeNull()
    expect(callChatCompletion).not.toHaveBeenCalled()
  })
})
