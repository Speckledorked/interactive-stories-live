// How things stand with the factions a character leads. Read by their player
// and by campaign admins. Nothing is decided here: that happens in a scene.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { factionsLedBy } from '@/lib/game/factionAccount'

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function GET(request: NextRequest, { params }: { params: { id: string; characterId: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return refuse('Unauthorized', 401)
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return refuse('You are not a member of this campaign', 403)
    const character = await prisma.character.findUnique({ where: { id: params.characterId }, select: { id: true, userId: true, campaignId: true } })
    if (!character || character.campaignId !== params.id) return refuse('Character not found', 404)
    const yours = character.userId === user.userId
    if (!yours && !isCampaignAdmin(membership.role)) return refuse('Only their player can see that', 403)
    return NextResponse.json({ factions: await factionsLedBy(character.id, yours) })
  } catch (error) {
    console.error('Get faction rule error:', error)
    return refuse('Could not load your faction', 500)
  }
}
