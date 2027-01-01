// src/lib/ai/provider.ts
// Which service answers chat-completion and embedding calls.
//
// Two options, chosen by which key is set — no separate mode flag that could
// disagree with the keys:
//   - AI_GATEWAY_API_KEY set  → Vercel AI Gateway. One OpenAI-compatible
//     endpoint in front of many vendors, so changing models is configuration.
//   - otherwise               → OpenAI directly, exactly as before.
//
// Everything here is read at CALL time, not import time, so tests and
// scripts can change the environment without re-importing modules.
//
// NOT routed through here: moderation.ts, which uses an OpenAI-only endpoint
// and still needs OPENAI_API_KEY.

const OPENAI_BASE_URL = 'https://api.openai.com/v1'
const GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1'

export function usingGateway(): boolean {
  return !!process.env.AI_GATEWAY_API_KEY
}

/** Key for chat, embedding and image calls; undefined when nothing is configured. */
export function chatApiKey(): string | undefined {
  return process.env.AI_GATEWAY_API_KEY || process.env.OPENAI_API_KEY
}

export function aiBaseUrl(): string {
  return usingGateway() ? GATEWAY_BASE_URL : OPENAI_BASE_URL
}

export function chatCompletionsUrl(): string {
  return `${aiBaseUrl()}/chat/completions`
}

export function isGatewayUrl(url: string): boolean {
  return url.startsWith(GATEWAY_BASE_URL)
}

// Lowest reasoning effort each model accepts. These calls are prose and
// small extractions with output caps written for non-reasoning models;
// thinking tokens are billed as output and count against that cap.
// Checked against the gateway's model catalog on 2026-12-26.
const REASONING_EFFORT: Record<string, 'none' | 'low'> = {
  'anthropic/claude-haiku-5.5': 'none',
  'deepseek/deepseek-v4-pro': 'none',
}
const DEFAULT_REASONING_EFFORT = 'low'

// Added to max_tokens when a model reasons, so thinking cannot eat the
// budget meant for the answer, and whenever JSON was asked for, because half
// a JSON object is worth nothing: the parse fails and the whole answer is
// thrown away. The caps at the call sites were measured on other models. A
// ceiling, not a spend.
const HEADROOM_TOKENS = 4_000

// Several companies host the same open-weight model and each keeps its own
// prompt cache. Left to choose, the gateway moves between them from one turn
// to the next, so the rules are paid for in full again and again. Fastest
// that caches first; the gateway still goes elsewhere if these are down.
// Measured 2027-01-01 on a real turn: 0.5 cents of input cached, 4.2 not.
const PREFERRED_HOSTS: Record<string, string[]> = {
  'moonshotai/kimi-k3.1-pro': ['baseten', 'fireworks', 'moonshotai'],
}

// The subscription counts as a host of its own. Naming any order without it
// spends prepaid credit instead.
const TOKEN_PASS = 'token-pass'

/**
 * Pure: adapt a request body written for OpenAI to the gateway.
 * Call sites keep one body shape; vendor differences live here.
 */
export function toGatewayPayload(payload: Record<string, any>, hasPass = false): Record<string, any> {
  const { prompt_cache_key, prompt_cache_retention, ...body } = payload
  const model = String(body.model ?? '')
  const effort = REASONING_EFFORT[model] ?? DEFAULT_REASONING_EFFORT

  body.reasoning = { effort }
  if ((effort !== 'none' || body.response_format) && typeof body.max_tokens === 'number') {
    body.max_tokens += HEADROOM_TOKENS
  }
  // Current Claude models reject a custom temperature.
  if (model.startsWith('anthropic/')) delete body.temperature

  body.providerOptions = {
    gateway: {
      // Several hosts serve the same open-weight model and some train on
      // what they receive. Prompts contain players' own writing.
      disallowPromptTraining: true,
      ...(PREFERRED_HOSTS[model] ? { order: [...(hasPass ? [TOKEN_PASS] : []), ...PREFERRED_HOSTS[model]] } : {}),
      // The gateway's equivalent of OpenAI's prompt_cache_* parameters.
      ...(prompt_cache_key ? { caching: 'auto' } : {}),
    },
  }
  return body
}

const MAX_STRAY_BRACES = 2

function parses(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/**
 * Pure: recover a JSON object wrapped in a Markdown fence or a sentence of
 * preamble, or followed by a stray closing brace. Models do all three even
 * when asked for JSON only. Returns the
 * input unchanged unless the unwrapped text is itself valid JSON, so prose
 * and genuinely broken output pass through untouched.
 */
export function unwrapJson(content: string, jsonRequested: boolean): string {
  if (parses(content)) return content
  const fenced = content.match(/^\s*```(?:json)?\s*\n([\s\S]*?)\n?\s*```\s*$/i)?.[1]
  if (fenced && parses(fenced)) return fenced
  if (jsonRequested) {
    let slice = content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)
    for (let extra = 0; slice && extra <= MAX_STRAY_BRACES; extra++) {
      if (parses(slice)) return slice
      slice = slice.slice(0, -1).trimEnd()
      if (!slice.endsWith('}')) break
    }
  }
  return content
}
