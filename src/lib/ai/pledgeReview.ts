// Judges what a piece of news does to a promise. Only the judging: which
// news counts, and what each verdict costs, is lib/game/pledgeReview.ts.
//
// Fails open to null, and the caller leaves every promise as it stands.

import { z } from 'zod'
import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { recordAICost, estimateTokenCount } from './cost-tracker'
import { chatApiKey } from './provider'

export interface PledgeToJudge {
  promise: string
  madeBy: string
  madeTo: string | null
  news: string[]
}

const VerdictSchema = z.object({
  promise: z.number().int(),
  verdict: z.enum(['stands', 'impossible', 'no_longer_matters', 'kept']),
  because: z.string().optional(),
  news: z.number().int().optional(),
})
export type PledgeVerdict = z.infer<typeof VerdictSchema>

const SYSTEM = `You weigh news against promises made in a tabletop roleplaying game. JSON only.
For each promise, decide what the news alone establishes:
- stands: it can still be kept, or the news does not settle it. This is the usual answer, and the right one whenever you are unsure. Harder is not impossible.
- impossible: the news rules out ever keeping it.
- no_longer_matters: the need for it is gone, or it has been done by somebody else.
- kept: the news itself shows the promise fulfilled, such as a promise to stand by somebody until a war ends, once that war has ended. Never assume the character did something the news does not say.
Use only the news given. Do not add facts, causes or names.`

export function buildPledgeReviewPrompt(pledges: PledgeToJudge[]): string {
  return `${pledges.map((p, i) => `PROMISE ${i + 1}: ${p.madeBy} promised ${p.madeTo ?? 'nobody in particular'}: "${p.promise}"
${p.news.map((n, j) => `  news ${j + 1}: ${n}`).join('\n')}`).join('\n\n')}

Return {"verdicts": [{"promise": 1, "verdict": "stands"}, {"promise": 2, "verdict": "impossible", "news": 1, "because": "One plain sentence the player will read, saying what happened."}]}
One entry per promise. "news" is the number of the news that settles it.`
}

/** Pure: every usable verdict, dropping any that names a promise it was not given. */
export function parsePledgeVerdicts(raw: unknown, count: number): PledgeVerdict[] | null {
  const list = (raw as { verdicts?: unknown } | null)?.verdicts
  if (!Array.isArray(list)) return null
  return list.flatMap((entry) => {
    const parsed = VerdictSchema.safeParse(entry)
    return parsed.success && parsed.data.promise >= 1 && parsed.data.promise <= count ? [parsed.data] : []
  })
}

export async function judgePledges(campaignId: string, pledges: PledgeToJudge[]): Promise<PledgeVerdict[] | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null
  const startTime = Date.now()
  const userPrompt = buildPledgeReviewPrompt(pledges)
  try {
    const result = await callChatCompletion({
      apiKey, model: AI_MODELS.EFFICIENT, systemPrompt: SYSTEM, userPrompt, temperature: 0.2, maxTokens: 2000, jsonMode: true,
    })
    if (!result.ok) return null
    await recordAICost({
      campaignId,
      model: AI_MODELS.EFFICIENT,
      requestType: 'pledge_review',
      inputTokens: result.usage.prompt_tokens || estimateTokenCount(SYSTEM + userPrompt),
      outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
      responseTimeMs: Date.now() - startTime,
      success: true,
    }).catch(console.error)
    return parsePledgeVerdicts(JSON.parse(result.content), pledges.length)
  } catch (error) {
    console.error('Weighing news against promises failed (they stand as they are):', error)
    return null
  }
}
