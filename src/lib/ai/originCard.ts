// One more origin card, in place of one somebody has begun as.

import type { AdvancementTrack } from '@/lib/game/advancementTrack'
import { callChatCompletion } from './chatCompletion'
import { recordAICost, estimateTokenCount } from './cost-tracker'
import { AI_MODELS } from './models'
import { chatApiKey } from './provider'
import { ARCHETYPE_RULES, ARCHETYPE_SHAPE, readArchetype, type GeneratedArchetype } from './worldExtras'
import type { GeneratedStatLabels } from './worldGenerator'

const SYSTEM = 'You design tabletop RPG onboarding content in JSON. You follow structural rules exactly.'

export interface CardRequest {
  campaignId: string
  title: string
  description: string
  universe: string
  statLabels?: GeneratedStatLabels
  track: AdvancementTrack | null
  factions: string[]
  capabilities: Array<{ key: string; domain: string; tier: number }>
  /** Every card this campaign has had. */
  written: Array<{ name: string; description: string }>
  origin: string
  lore?: string
}

export function buildCardPrompt(r: CardRequest): string {
  return `You are writing one ready-made character for a player joining a tabletop RPG campaign.

Universe: ${r.universe}
Campaign: "${r.title}"${r.description ? `\nDescription: "${r.description}"` : ''}
Factions in this world: ${r.factions.join(', ') || 'none yet'}
Learnable systems (capability keys): ${r.capabilities.map((c) => `${c.key} (${c.domain}, tier ${c.tier})`).join('; ') || 'none yet'}
Rank ladder, lowest first: ${r.track && r.track.tiers.length > 0 ? r.track.tiers.map((t) => t.label).join(', ') : 'none: give "none"'}
The character stats in this world's vocabulary: ${r.statLabels ? Object.entries(r.statLabels).map(([k, v]) => `${k} = "${v.label}"`).join(', ') : 'not named yet, so do not mention any stat by name'}
${r.lore ? `\nCANON LORE, the highest authority on this world:\n<canon>\n${r.lore}\n</canon>\n` : ''}
ALREADY WRITTEN:
${r.written.map((c) => `- ${c.name}: ${c.description}`).join('\n')}

Write a new one, with origin_familiarity ${r.origin}. They must be somebody else entirely: another trade or calling, other gear, other strengths and another tie than any of those above.

Return {"archetype": ${ARCHETYPE_SHAPE}}

Rules:
${ARCHETYPE_RULES}`
}

/** Null when nothing usable came back. */
export async function writeOriginCard(request: CardRequest): Promise<GeneratedArchetype | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null
  const userPrompt = buildCardPrompt(request)
  const startTime = Date.now()
  const result = await callChatCompletion({
    apiKey, model: AI_MODELS.EFFICIENT, systemPrompt: SYSTEM, userPrompt, temperature: 0.9, maxTokens: 2000, jsonMode: true,
  })
  if (!result.ok) return null
  await recordAICost({
    campaignId: request.campaignId,
    model: AI_MODELS.EFFICIENT,
    requestType: 'origin_card',
    inputTokens: result.usage.prompt_tokens || estimateTokenCount(SYSTEM + userPrompt),
    outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
    responseTimeMs: Date.now() - startTime,
    success: true,
  }).catch(console.error)

  const card = readArchetype(
    JSON.parse(result.content)?.archetype,
    new Set(request.capabilities.map((c) => c.key)),
    new Set(request.factions.map((f) => f.toLowerCase())),
    request.statLabels
  )
  const again = card && request.written.some((c) => c.name.trim().toLowerCase() === card.name.trim().toLowerCase())
  // Without stats the quick start cannot offer it.
  return card && card.suggestedStats && !again ? card : null
}
