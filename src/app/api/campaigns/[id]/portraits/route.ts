// Ask for a portrait (POST) and check on it (GET).
//
// A player may paint their own characters; an admin may paint any character
// or NPC. Any member may look, within the fog of war.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin, visibleTo } from '@/lib/api/visibility'
import { requestPortrait } from '@/lib/game/portraits'
import { portraitState, type PortraitKind } from '@/lib/game/portraitTypes'

const PORTRAIT_FIELDS = { portraitUrl: true, portraitStatus: true, portraitRequestedAt: true } as const

type Subject = {
  kind: PortraitKind
  id: string
  mayPaint: boolean
  row: { portraitUrl: string | null; portraitStatus: string; portraitRequestedAt: Date | null }
}

async function loadSubject(
  request: NextRequest,
  campaignId: string,
  kind: unknown,
  id: unknown
): Promise<Subject | { response: NextResponse }> {
  const user = await getUser(request)
  if (!user) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const membership = await getCampaignMembership(user.userId, campaignId)
  if (!membership) {
    return { response: NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 }) }
  }
  if ((kind !== 'character' && kind !== 'npc') || typeof id !== 'string' || !id) {
    return { response: NextResponse.json({ error: 'kind and id are required' }, { status: 400 }) }
  }

  const isAdmin = isCampaignAdmin(membership.role)
  if (kind === 'character') {
    const row = await prisma.character.findFirst({
      where: { id, campaignId },
      select: { userId: true, ...PORTRAIT_FIELDS },
    })
    if (row) {
      return { kind, id, row, mayPaint: isAdmin || row.userId === user.userId }
    }
  } else {
    const row = await prisma.nPC.findFirst({
      where: { id, campaignId, ...visibleTo('npc', membership.role) },
      select: PORTRAIT_FIELDS,
    })
    if (row) return { kind, id, row, mayPaint: isAdmin }
  }
  return { response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
}

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const query = new URL(request.url).searchParams
    const subject = await loadSubject(request, params.id, query.get('kind'), query.get('id'))
    if ('response' in subject) return subject.response
    return NextResponse.json(portraitState(subject.row))
  } catch (error) {
    console.error('Get portrait error:', error)
    return NextResponse.json({ error: 'Failed to load the portrait' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const body = await request.json().catch(() => null)
    const subject = await loadSubject(request, params.id, body?.kind, body?.id)
    if ('response' in subject) return subject.response
    if (!subject.mayPaint) {
      return NextResponse.json({ error: 'You can only paint your own characters' }, { status: 403 })
    }

    if (!(await requestPortrait(subject.kind, subject.id))) {
      const pending = portraitState(subject.row).status === 'PENDING'
      return NextResponse.json(
        { error: pending ? 'This portrait is already being painted' : 'A portrait can be repainted once a day' },
        { status: 429 }
      )
    }
    return NextResponse.json({ status: 'PENDING' }, { status: 202 })
  } catch (error) {
    console.error('Request portrait error:', error)
    return NextResponse.json({ error: 'Failed to start the portrait' }, { status: 500 })
  }
}
