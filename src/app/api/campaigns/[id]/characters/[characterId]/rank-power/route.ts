// Somebody has a rank that is built on a power, and none was written down.
// They say which, once. What can be said is worked out here, not sent.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { holdRankPower } from '@/lib/game/rankNeeds'

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function POST(request: NextRequest, { params }: { params: { id: string; characterId: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return refuse('Unauthorized', 401)
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return refuse('You are not a member of this campaign', 403)
    const character = await prisma.character.findUnique({
      where: { id: params.characterId, campaignId: params.id }, select: { userId: true },
    })
    if (!character) return refuse('Character not found', 404)
    if (character.userId !== user.userId && !isCampaignAdmin(membership.role)) return refuse('You can only update your own characters', 403)

    const body = await request.json().catch(() => null)
    if (typeof body?.powerId !== 'string') return refuse('Choose one first.', 400)
    return (await holdRankPower(params.id, params.characterId, body.powerId))
      ? NextResponse.json({ success: true })
      : refuse('That is not open to them now. Look at the page again.', 409)
  } catch (error) {
    console.error('Choosing what a rank is built on failed:', error)
    return refuse('That did not go through. Try again in a moment.', 500)
  }
}
