// One small question with a JSON answer, for game code that has decided what
// to ask and what to do with the answer (#642). Which service, which model,
// what it cost and what came back unusable all stay on this side.

import { callChatCompletion } from './chatCompletion'
import { estimateTokenCount, recordAICost } from './cost-tracker'
import { AI_MODELS } from './models'
import { chatApiKey } from './provider'

export interface Question {
  campaignId: string
  /** What the cost is recorded as. */
  purpose: string
  sceneId?: string
  system?: string
  prompt: string
  temperature: number
  maxTokens: number
  /** Tried in turn until one gives something usable. The cheap one unless said. */
  models?: Array<'BACKUP' | 'EFFICIENT'>
}

/** Whether there is anything to ask. */
export const canAsk = (): boolean => Boolean(chatApiKey())

/** `read` turns the answer into what was wanted, or null when it is no use.
 *  Null when nothing usable came back. */
export async function askForJson<T>(question: Question, read: (answer: any) => T | null): Promise<T | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null
  const { campaignId, purpose, sceneId, system, prompt, temperature, maxTokens } = question
  for (const tier of question.models ?? ['EFFICIENT']) {
    const model = AI_MODELS[tier]
    const startTime = Date.now()
    const result = await callChatCompletion({ apiKey, model, systemPrompt: system, userPrompt: prompt, temperature, maxTokens, jsonMode: true })
    if (!result.ok) {
      console.error(`${purpose} failed on ${model} (${result.status})`)
      continue
    }
    await recordAICost({
      campaignId, model, requestType: purpose, ...(sceneId ? { sceneId } : {}),
      inputTokens: result.usage.prompt_tokens || estimateTokenCount((system ?? '') + prompt),
      outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
      responseTimeMs: Date.now() - startTime, success: true,
    }).catch(console.error)
    try {
      const answer = read(JSON.parse(result.content))
      if (answer !== null) return answer
    } catch {
      // Not JSON, or not the shape asked for.
    }
    console.error(`${purpose} from ${model} was not usable`)
  }
  return null
}
