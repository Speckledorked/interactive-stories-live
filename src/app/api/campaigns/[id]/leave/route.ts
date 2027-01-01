// POST /api/campaigns/[id]/leave - leave a campaign you are in
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { handleRouteError } from '@/lib/api/errors'
import { leaveCampaign } from '@/lib/game/departures'

const REFUSALS = {
  'not-a-member': { status: 403, error: 'Not a member of this campaign' },
  'nobody-else': { status: 409, error: 'Nobody else is in this campaign. Delete it instead.' },
  'needs-successor': { status: 409, error: 'Choose who takes over first.' },
  'bad-successor': { status: 400, error: 'Whoever takes over has to be in this campaign.' },
} as const

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await requireAuth(request)
    const body = await request.json().catch(() => ({}))
    const successorId = typeof body?.successorId === 'string' ? body.successorId : undefined
    const result = await leaveCampaign(params.id, user.userId, successorId)
    if (result === 'left') return NextResponse.json({ success: true })
    const { status, error } = REFUSALS[result]
    return NextResponse.json({ error }, { status })
  } catch (error) {
    return handleRouteError(error, 'Error leaving campaign', 'Failed to leave the campaign')
  }
}
