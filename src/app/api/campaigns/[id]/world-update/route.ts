// "Update this world" (GET what it would do or how it is going, POST to
// start). Campaign admins only. The work is lib/game/worldUpdate.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { requireCampaignAdmin } from '@/lib/db/campaignAccess'
import { startWorldUpdate, worldUpdateView } from '@/lib/game/worldUpdate/queue'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const admin = await requireCampaignAdmin(user.userId, params.id, 'Only campaign admins can update a world')
    if ('response' in admin) return admin.response
    return NextResponse.json(await worldUpdateView(params.id))
  } catch (error) {
    console.error('World update status error:', error)
    return NextResponse.json({ error: 'Could not check this world for updates' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const admin = await requireCampaignAdmin(user.userId, params.id, 'Only campaign admins can update a world')
    if ('response' in admin) return admin.response
    const rateLimit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit)

    const body = await request.json().catch(() => null)
    if (await startWorldUpdate(params.id, user.userId, body?.retry === true) === 'seeding') {
      return NextResponse.json({ error: 'This world is still being built. Try again when it is ready.' }, { status: 409 })
    }
    return NextResponse.json(await worldUpdateView(params.id), { status: 202 })
  } catch (error) {
    console.error('World update start error:', error)
    return NextResponse.json({ error: 'The update could not be started' }, { status: 500 })
  }
}
