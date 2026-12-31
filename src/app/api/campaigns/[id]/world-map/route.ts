// The living map: who holds what, where armies are, how goods move.
// What each viewer may see is decided in lib/game/worldMap/view.ts.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { worldMapFor } from '@/lib/game/worldMap/view'

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return NextResponse.json({ error: 'You are not a member of this campaign' }, { status: 403 })
    return NextResponse.json(await worldMapFor(params.id, membership.role))
  } catch (error) {
    console.error('Get world map error:', error)
    return NextResponse.json({ error: 'Could not draw the map' }, { status: 500 })
  }
}
