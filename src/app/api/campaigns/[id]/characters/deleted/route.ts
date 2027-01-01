// GET  /api/campaigns/[id]/characters/deleted - the ones you may bring back
// POST /api/campaigns/[id]/characters/deleted - bring one back: { characterId }
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth'
import { handleRouteError } from '@/lib/api/errors'
import { bringBack, deletedCharacters } from '@/lib/game/deletedCharacters'

async function viewerOf(request: NextRequest, campaignId: string) {
  const { userId } = await requireAuth(request)
  const member = await prisma.campaignMembership.findUnique({ where: { userId_campaignId: { userId, campaignId } }, select: { role: true } })
  return member && { userId, runsIt: member.role === 'ADMIN' }
}
const notAMember = () => NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 })

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const viewer = await viewerOf(request, params.id)
    if (!viewer) return notAMember()
    return NextResponse.json({ characters: await deletedCharacters(params.id, viewer) })
  } catch (error) {
    return handleRouteError(error, 'Error listing deleted characters', 'Failed to load deleted characters')
  }
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const viewer = await viewerOf(request, params.id)
    if (!viewer) return notAMember()
    const { characterId } = await request.json().catch(() => ({}))
    if (typeof characterId !== 'string') return NextResponse.json({ error: 'Say which character' }, { status: 400 })
    if (await bringBack(params.id, characterId, viewer)) return NextResponse.json({ success: true })
    return NextResponse.json({ error: 'There is nobody here to bring back. It may have been too long.' }, { status: 404 })
  } catch (error) {
    return handleRouteError(error, 'Error bringing a character back', 'Could not bring them back')
  }
}
