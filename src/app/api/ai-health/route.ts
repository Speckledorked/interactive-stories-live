// src/app/api/ai-health/route.ts
// Pipeline diagnostics: answers "why am I getting generic fallbacks?"
// Makes one tiny real completion call per configured model — using the
// same parameter shape and compat wrapper as the app's actual calls — and
// returns exactly what the provider said. It never echoes the API key,
// only the provider's error text.
//
// Platform-admin only (#509). This used to be anonymous, with a rate limit
// standing in for a gate, and the two are not the same thing: the limit was
// keyed on the literal string 'anonymous', so it was one shared bucket for
// the entire internet rather than per-caller. Anyone who knew the path could
// hold it at its ceiling indefinitely, spending money on every hit and
// denying the operator the diagnostic at the same time. It also published
// the provider's raw error text and the deployment's whole model roster to
// unauthenticated callers.
//
// The rate limit stays, now keyed per admin, because the cheap-but-not-free
// call is still worth bounding against a stuck dashboard tab.

import { NextRequest, NextResponse } from 'next/server'
import { AI_MODELS } from '@/lib/ai/models'
import { openaiFetch } from '@/lib/ai/openaiCompat'
import { checkRateLimit } from '@/lib/rateLimit'
import { getUser } from '@/lib/auth'
import { isPlatformAdminEmail } from '@/lib/auth/platformAdmin'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { chatApiKey, chatCompletionsUrl, usingGateway } from '@/lib/ai/provider'

export const maxDuration = 60
export const dynamic = 'force-dynamic'

interface ModelCheck {
  tier: string
  model: string
  ok: boolean
  status?: number
  error?: string
  reply?: string
}

export async function GET(request: NextRequest) {
  const user = await getUser(request)
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isPlatformAdminEmail(user.email)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  }

  const rateLimit = await checkRateLimit(user.userId, 'ai-health', 4, 60)
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: 'Too many health checks — try again in a minute.' }, { status: 429 })
  }

  const apiKey = chatApiKey()
  if (!apiKey) {
    return NextResponse.json({
      ok: false,
      keyPresent: false,
      error: 'Neither AI_GATEWAY_API_KEY nor OPENAI_API_KEY is set in this deployment environment.',
      checks: [],
    })
  }

  const checks: ModelCheck[] = []
  for (const [tier, model] of Object.entries(AI_MODELS)) {
    // An image model cannot answer a chat call; checking it here only ever
    // reported a failure that was not one.
    if (tier === 'IMAGE') continue
    try {
      // Deliberately mirrors the app's call shape (max_tokens + custom
      // temperature) so this exercises the same compat path real calls do.
      const response = await openaiFetch(chatCompletionsUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
          temperature: 0.7,
          max_tokens: 10,
        }),
      })
      if (response.ok) {
        const data = await response.json()
        checks.push({ tier, model, ok: true, reply: data.choices?.[0]?.message?.content?.slice(0, 40) })
      } else {
        const body = await response.text()
        checks.push({ tier, model, ok: false, status: response.status, error: body.slice(0, 600) })
      }
    } catch (error) {
      checks.push({ tier, model, ok: false, error: String(error).slice(0, 300) })
    }
  }

  // Always OpenAI, whichever provider serves chat. It fails closed, so an
  // unusable key here blocks every player action.
  const moderation = !process.env.OPENAI_API_KEY
    ? 'off: OPENAI_API_KEY is not set'
    : (await moderatePlayerText('hello')).unavailable
      ? 'failing: player actions are being blocked'
      : 'ok'

  return NextResponse.json({
    ok: checks.every(c => c.ok) && moderation === 'ok',
    keyPresent: true,
    provider: usingGateway() ? 'gateway' : 'openai',
    moderation,
    checks,
    note: 'Each check uses the same parameter shape as real gameplay calls, routed through the compatibility wrapper.',
  })
}
