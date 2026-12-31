// The living map: who holds what, where armies are, how goods move.
// What each viewer may see is decided in lib/game/worldMap/view.ts.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { chartWorld } from '@/lib/game/worldMap/chart'
import { movePlace } from '@/lib/game/worldMap/pictureFile'
import { worldMapFor } from '@/lib/game/worldMap/view'

export const maxDuration = 60

/** Only an admin gets what they ask for here; view.ts decides. */
const wantsAll = (request: NextRequest) => request.nextUrl.searchParams.get('everything') === '1'

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return NextResponse.json({ error: 'You are not a member of this campaign' }, { status: 403 })
    return NextResponse.json(await worldMapFor(params.id, { userId: user.userId, role: membership.role, everything: wantsAll(request) }))
  } catch (error) {
    console.error('Get world map error:', error)
    return NextResponse.json({ error: 'Could not draw the map' }, { status: 500 })
  }
}

/** Put a place somewhere else on the admin's own map picture. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (membership?.role !== 'ADMIN') return NextResponse.json({ error: 'Only campaign admins can move places' }, { status: 403 })
    const { placeId, x, y } = (await request.json().catch(() => null)) ?? {}
    if (typeof placeId !== 'string' || !Number.isFinite(x) || !Number.isFinite(y)) return NextResponse.json({ error: 'Say which place, and where' }, { status: 400 })
    if (!(await movePlace(params.id, placeId, { x, y }))) return NextResponse.json({ error: 'There is no such place on a map of your own' }, { status: 404 })
    return NextResponse.json({ map: await worldMapFor(params.id, { userId: user.userId, role: membership.role, everything: wantsAll(request) }) })
  } catch (error) {
    console.error('Move place error:', error)
    return NextResponse.json({ error: 'It could not be moved just now.' }, { status: 500 })
  }
}

/** Lay the map out again from the world's own geography. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership || membership.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Only campaign admins can redraw the map' }, { status: 403 })
    }
    const limit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!limit.allowed) return rateLimitExceededResponse(limit)
    const charted = await chartWorld(params.id, 'redraw')
    if (!charted) return NextResponse.json({ error: 'The map could not be redrawn just now. Nothing has changed.' }, { status: 502 })
    return NextResponse.json({ added: charted.added, map: await worldMapFor(params.id, { userId: user.userId, role: membership.role, everything: wantsAll(request) }) })
  } catch (error) {
    console.error('Redraw world map error:', error)
    return NextResponse.json({ error: 'The map could not be redrawn just now. Nothing has changed.' }, { status: 500 })
  }
}
