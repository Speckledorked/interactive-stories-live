// What led to one chronicle event, and what came of it.
//
// Same fog and same sentences as the chronicle itself. A hidden event is
// "not found" rather than "forbidden", so ids cannot be probed.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { buildWorldEventFog } from '@/lib/api/worldEventFog'
import { getTraceEvent, tellEvents, traceEvents } from '@/lib/game/eventTrace'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; eventId: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const campaignId = params.id
    const membership = await getCampaignMembership(user.userId, campaignId)
    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 })
    }

    const [isVisible, event] = await Promise.all([
      buildWorldEventFog(campaignId, membership.role),
      getTraceEvent(campaignId, params.eventId),
    ])
    if (!event || !isVisible(event)) {
      return NextResponse.json({ error: 'No such event' }, { status: 404 })
    }

    const [causes, effects] = await Promise.all([
      traceEvents(event, 'causes', isVisible),
      traceEvents(event, 'effects', isVisible),
    ])
    const [told, ledTo, cameOf] = await Promise.all(
      [[event], causes, effects].map((events) => tellEvents(campaignId, membership.role, events))
    )
    return NextResponse.json({ involving: told[0]?.involving ?? [], causes: ledTo, effects: cameOf })
  } catch (error) {
    console.error('Trace world event error:', error)
    return NextResponse.json({ error: 'Failed to trace this event' }, { status: 500 })
  }
}
