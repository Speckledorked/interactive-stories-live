// src/lib/ai/models.ts
// Central model configuration. Every call site imports from here
// instead of hardcoding a model string, so rolling out a new generation is
// a one-file change instead of a grep-and-replace across the codebase.
//
// Verified against https://developers.openai.com/api/docs/pricing on
// 2026-07-08 — gpt-4.1 / gpt-4.1-mini no longer appeared in the current
// lineup there, superseded by the gpt-5.4 series. If OpenAI has renamed or
// deprecated these since, this is the only place that needs updating.
//
// Through the gateway (see provider.ts) the tiers use other vendors' models,
// priced and checked against its catalog on 2026-12-26. AI_MODEL_FLAGSHIP,
// AI_MODEL_BACKUP and AI_MODEL_EFFICIENT override a tier on either provider; use the
// provider's own naming ("creator/model" on the gateway), and add a price to
// cost-tracker.ts for anything new. `npm run compare:models` compares the
// narration candidates side by side.
import { usingGateway } from './provider'

const OPENAI_TIERS = { FLAGSHIP: 'gpt-5.4', BACKUP: 'gpt-5.4-mini', EFFICIENT: 'gpt-5.4-mini' }
// Narration order chosen by the owner from a blind comparison (2026-12-30).
const GATEWAY_TIERS = {
  FLAGSHIP: 'moonshotai/kimi-k3.1-pro',
  BACKUP: 'anthropic/claude-sonnet-5.6',
  EFFICIENT: 'anthropic/claude-haiku-5.5',
}

function tier(name: keyof typeof GATEWAY_TIERS): string {
  return process.env[`AI_MODEL_${name}`] || (usingGateway() ? GATEWAY_TIERS : OPENAI_TIERS)[name]
}

export const AI_MODELS = {
  // Narrative-critical calls where output quality matters most: main scene
  // resolution, new-scene intros.
  get FLAGSHIP(): string {
    return tier('FLAGSHIP')
  },
  // Narration when FLAGSHIP fails, so players are not dropped straight to the
  // background model mid-story. On OpenAI there is no middle model, so this
  // is EFFICIENT and the chain below collapses to the original two.
  get BACKUP(): string {
    return tier('BACKUP')
  },
  // Structured extraction / background tasks where a smaller, cheaper model
  // is appropriate: map layout extraction, consequence extraction, offscreen
  // event generation, stub NPC/faction enrichment, world generation.
  //
  // #230: also serves as client.ts's fallback model when FLAGSHIP hard-
  // fails — the SAME (already token-budgeted) request is reused for that
  // fallback attempt with no separate, smaller budget, which only works
  // because both tiers' context windows dwarf that budget. See
  // tokenBudget.ts's DEFAULT_TOKEN_BUDGET comment.
  get EFFICIENT(): string {
    return tier('EFFICIENT')
  },
  // #96: scene illustration. Image generation is branded separately from
  // the chat-completion lineup above (OpenAI's own naming, not this file's
  // convention) — verify this is still the current model before enabling
  // sceneImageGenerationEnabled in production; image models roll over
  // independently of the gpt-5.4 series. Always OpenAI direct, never the
  // gateway.
  IMAGE: 'gpt-image-1',
} as const

/** Narration models in the order to try them, without repeats. */
export function narrationChain(): string[] {
  return [...new Set([AI_MODELS.FLAGSHIP, AI_MODELS.BACKUP, AI_MODELS.EFFICIENT])]
}
