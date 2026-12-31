// src/app/api/campaigns/[id]/world-extras/route.ts
// Backfill origin archetypes + the corruption theme for an EXISTING
// campaign. New campaigns get these at creation (see campaigns/route.ts);
// campaigns created before that feature existed — or whose generation
// failed — can opt in here from the admin panel instead of being
// permanently locked out. Runs the same generator against the campaign's
// real current factions/capabilities/stat labels.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { fillWorldExtras } from '@/lib/game/worldExtrasBackfill'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { requireCampaignAdmin } from '@/lib/db/campaignAccess'

export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id
    const adminCheck = await requireCampaignAdmin(user.userId, campaignId, 'Only campaign admins can generate world extras')
    if ('response' in adminCheck) return adminCheck.response

    const rateLimit = await checkRateLimit(
      user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds
    )
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit)

    const filled = await fillWorldExtras(campaignId)
    switch (filled.status) {
      case 'not_found':
        return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
      case 'complete':
        return NextResponse.json({ error: 'This campaign already has archetypes, its themes and an advancement track.' }, { status: 409 })
      case 'generation_failed':
        return NextResponse.json({ error: 'Generation failed — try again in a moment' }, { status: 502 })
      case 'filled': {
        const { status: _status, ...result } = filled
        return NextResponse.json(result)
      }
    }
  } catch (error) {
    console.error('World extras backfill error:', error)
    return NextResponse.json({ error: 'Failed to generate world extras' }, { status: 500 })
  }
}
