// The persisted 2d6 rolls of a scene's latest exchange, for the table.
// Faces come from DiceRoll, never from the client.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { rollsShownFor } from '@/lib/game/rollsShown'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; sceneId: string } },
) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return NextResponse.json({ error: 'You are not a member of this campaign' }, { status: 403 })
    const rolls = await rollsShownFor(params.id, params.sceneId, { userId: user.userId, role: membership.role })
    if (!rolls) return NextResponse.json({ error: 'Scene not found' }, { status: 404 })
    return NextResponse.json({ rolls })
  } catch (error) {
    console.error('Get scene rolls error:', error)
    return NextResponse.json({ error: 'Could not read the rolls' }, { status: 500 })
  }
}
