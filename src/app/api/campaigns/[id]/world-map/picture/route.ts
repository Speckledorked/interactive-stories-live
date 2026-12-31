// A campaign's own map picture. Everybody gets the part their character
// knows; only an admin may put one in or take it out.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { BadPicture, pictureFor, removePicture, setPicture } from '@/lib/game/worldMap/pictureFile'
import { worldMapFor } from '@/lib/game/worldMap/view'

export const maxDuration = 60

/** What the server can be sent in one go. The page shrinks a picture to fit. */
const MOST_BYTES = 4_400_000

const wantsAll = (request: NextRequest) => request.nextUrl.searchParams.get('everything') === '1'

async function admin(request: NextRequest, campaignId: string): Promise<{ userId: string } | NextResponse> {
  const user = await getUser(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const membership = await getCampaignMembership(user.userId, campaignId)
  if (membership?.role !== 'ADMIN') return NextResponse.json({ error: 'Only campaign admins can change the map' }, { status: 403 })
  return { userId: user.userId }
}

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const membership = await getCampaignMembership(user.userId, params.id)
    if (!membership) return NextResponse.json({ error: 'You are not a member of this campaign' }, { status: 403 })
    const image = await pictureFor(params.id, { userId: user.userId, role: membership.role, everything: wantsAll(request) })
    if (!image) return NextResponse.json({ error: 'This campaign has no map picture' }, { status: 404 })
    return new NextResponse(new Uint8Array(image), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Get map picture error:', error)
    return NextResponse.json({ error: 'The map picture could not be shown' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const who = await admin(request, params.id)
    if (who instanceof NextResponse) return who
    const limit = await checkRateLimit(who.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!limit.allowed) return rateLimitExceededResponse(limit)
    const tooBig = () => NextResponse.json({ error: 'That picture is too large.' }, { status: 413 })
    if (Number(request.headers.get('content-length') ?? 0) > MOST_BYTES) return tooBig()
    const upload = Buffer.from(await request.arrayBuffer())
    if (upload.length > MOST_BYTES) return tooBig()
    const set = await setPicture(params.id, upload)
    return NextResponse.json({ ...set, map: await worldMapFor(params.id, { userId: who.userId, role: 'ADMIN', everything: wantsAll(request) }) })
  } catch (error) {
    if (error instanceof BadPicture) return NextResponse.json({ error: error.message }, { status: 400 })
    console.error('Set map picture error:', error)
    return NextResponse.json({ error: 'The picture could not be put in just now. Nothing has changed.' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const who = await admin(request, params.id)
    if (who instanceof NextResponse) return who
    await removePicture(params.id)
    return NextResponse.json({ map: await worldMapFor(params.id, { userId: who.userId, role: 'ADMIN', everything: wantsAll(request) }) })
  } catch (error) {
    console.error('Remove map picture error:', error)
    return NextResponse.json({ error: 'The picture could not be taken out just now.' }, { status: 500 })
  }
}
