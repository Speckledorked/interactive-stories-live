// src/app/api/campaigns/[id]/archetypes/route.ts
// Origin archetype cards for the character creation wizard — readable by
// any campaign member (players pick from these when making a character).

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { parseAdvancementTrack } from '@/lib/game/advancementTrack'
import { cardStart, openPowers } from '@/lib/game/cardStarts'
import { askForOverdueCards, cardsComing } from '@/lib/game/takenCards'
import { getCampaignMembership } from '@/lib/db/campaignAccess'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id
    const membership = await getCampaignMembership(user.userId, campaignId)
    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 })
    }

    // Somebody already looking asks again every few seconds. Only the first
    // look may have an overdue card written, or each of them could pay for one.
    const waiting = request.nextUrl.searchParams.has('waiting')
    const [written, campaign, powers] = await Promise.all([
      prisma.campaignArchetype.findMany({
        where: { campaignId },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.campaign.findUnique({ where: { id: campaignId }, select: { advancementTrack: true } }),
      openPowers(campaignId),
      waiting ? null : askForOverdueCards(campaignId).catch((err) => console.error('Asking for overdue origin cards failed (non-critical):', err)),
    ])
    const track = parseAdvancementTrack(campaign?.advancementTrack)

    const cards = written.filter((card) => !card.takenAt)

    return NextResponse.json({
      archetypes: cards.map((card) => ({ ...card, ...cardStart(card, powers, track) })),
      coming: cardsComing(written),
    })
  } catch (error) {
    console.error('Get archetypes error:', error)
    return NextResponse.json({ error: 'Failed to get archetypes' }, { status: 500 })
  }
}
