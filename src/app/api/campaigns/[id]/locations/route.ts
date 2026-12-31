// src/app/api/campaigns/[id]/locations/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { visibleTo, isCampaignAdmin } from '@/lib/api/visibility'
import { getUser } from '@/lib/auth'
import { redactGmNotesList } from '@/lib/game/visibility'
import { getCampaignMembership, requireCampaignAdmin } from '@/lib/db/campaignAccess'
import { asBelieved, onlyKnown, placesKnownTo } from '@/lib/game/placeKnowledge'
import { deriveResourceSlots } from '@/lib/game/resourceSlots'
import { attachLocationToGraph } from '@/lib/game/locationGraph'

// GET /api/campaigns/:id/locations - List all locations for a campaign
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id

    // Check if user is a member
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    const isAdmin = isCampaignAdmin(membership.role)

    // Get all locations for the campaign — admins see undiscovered ones too
    // (so they can manage them), others see only what the party has found.
    // A player gets the ones their characters know, as they know them.
    const known = await placesKnownTo(campaignId, { userId: user.userId, role: membership.role })
    const found = await prisma.location.findMany({
      where: { campaignId, ...visibleTo('location', membership.role), ...onlyKnown(known) },
      orderBy: { name: 'asc' },
    })
    const locations = found.map((l) => asBelieved(l, known))

    return NextResponse.json({ locations: redactGmNotesList(locations, isAdmin) })
  } catch (error) {
    console.error('Get locations error:', error)
    return NextResponse.json(
      { error: 'Failed to get locations' },
      { status: 500 }
    )
  }
}

// POST /api/campaigns/:id/locations - Create a new location
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id
    const body = await request.json()

    // Check if user is admin
    const adminCheck = await requireCampaignAdmin(user.userId, campaignId, 'Only campaign admins can create locations')
    if ('response' in adminCheck) return adminCheck.response

    // Validate required fields
    if (!body.name) {
      return NextResponse.json(
        { error: 'Location name is required' },
        { status: 400 }
      )
    }

    // Create location
    const location = await prisma.location.create({
      data: {
        campaignId,
        name: body.name,
        description: body.description || null,
        locationType: body.locationType || null,
        gmNotes: body.gmNotes || null,
        ownerFactionId: body.ownerFactionId || null,
        isDiscovered: body.isDiscovered !== undefined ? body.isDiscovered : true,
        // #445 (F-04): #378 wired deriveResourceSlots into three of the four
        // creation paths and missed this one — the hand-authoring surface an
        // admin actually uses. A location created here produced nothing at
        // all, so logisticsTick's extraction and supply-route passes both
        // skipped it forever, exactly the failure #378 set out to close.
        resourceSlots: deriveResourceSlots({
          name: body.name,
          locationType: body.locationType ?? null,
          description: body.description ?? null,
        }),
      },
    })

    // #445 (F-04): and it joins the world graph. Every graph reader treats
    // an edgeless location as unreachable and falls back silently, so an
    // admin-created place was invisible to the simulation while looking
    // perfectly real in the UI. Best-effort: the location is already
    // committed, and a missing edge must not fail the request.
    await attachLocationToGraph(prisma, campaignId, location.id)

    return NextResponse.json({ location }, { status: 201 })
  } catch (error) {
    console.error('Create location error:', error)
    return NextResponse.json(
      { error: 'Failed to create location' },
      { status: 500 }
    )
  }
}
