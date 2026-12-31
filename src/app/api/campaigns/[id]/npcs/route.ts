// src/app/api/campaigns/[id]/npcs/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { isUniqueConstraintViolation } from '@/lib/game/worldUpdaters/uniqueConstraintGuard'
import { prisma } from '@/lib/prisma'
import { visibleTo, isCampaignAdmin } from '@/lib/api/visibility'
import { getUser } from '@/lib/auth'
import { redactGmNotesList } from '@/lib/game/visibility'
import { resolveOrCreateLocationId } from '@/lib/game/worldUpdaters/locations'
import { getCampaignMembership, requireCampaignAdmin } from '@/lib/db/campaignAccess'
import { tidyVoice } from '@/lib/game/voices'
import { guardNpcLeaderAssignment } from '@/lib/game/leadershipGuard'

// GET /api/campaigns/:id/npcs - List all NPCs for a campaign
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

    // Fog of war: admins see undiscovered NPCs too (they manage them);
    // everyone else sees only what the party has actually found.
    const npcs = await prisma.nPC.findMany({
      where: { campaignId, ...visibleTo('npc', membership.role) },
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json({
      npcs: redactGmNotesList(npcs, isAdmin).map((npc) => (isAdmin ? npc : { ...npc, voice: null })),
    })
  } catch (error) {
    console.error('Get NPCs error:', error)
    return NextResponse.json(
      { error: 'Failed to get NPCs' },
      { status: 500 }
    )
  }
}

// POST /api/campaigns/:id/npcs - Create a new NPC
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
    const adminCheck = await requireCampaignAdmin(user.userId, campaignId, 'Only campaign admins can create NPCs')
    if ('response' in adminCheck) return adminCheck.response

    // Validate required fields
    if (!body.name) {
      return NextResponse.json(
        { error: 'NPC name is required' },
        { status: 400 }
      )
    }

    const isDiscovered = body.isDiscovered !== undefined ? body.isDiscovered : true
    // Resolve/create the matching Location row and link it via locationId
    // alongside the free-text field (see #425 — Location
    // stored as free text alongside the FK). Mirrors this NPC's own discovery
    // intent rather than assuming true: an admin building in an
    // undiscovered NPC as background lore shouldn't force-reveal the
    // location either.
    const locationId = await resolveOrCreateLocationId(prisma, campaignId, body.currentLocation, isDiscovered)

    // #275: "at most one leader either way" — reject/auto-demote a
    // conflicting claim before it's ever written, rather than leaving the
    // faction with two simultaneous leaders for the integrity engine to
    // find later.
    const factionRole = body.factionId ? (body.factionRole || 'MEMBER') : null
    if (factionRole === 'LEADER') {
      const guard = await guardNpcLeaderAssignment(campaignId, body.factionId, null)
      if (!guard.ok) {
        return NextResponse.json({ error: guard.error }, { status: 400 })
      }
    }

    // #400: guarded like every other creator of a name-unique model. Phase
    // 1b gave NPC.name a real case-insensitive DB constraint; an admin
    // adding an NPC while the AI mints a stub with the same name mid-scene
    // got a raw 500. This convention was previously enforced only across a
    // hardcoded seven-file allowlist, and this route was file #8.
    let npc
    try {
      npc = await prisma.nPC.create({
      data: {
        campaignId,
        name: body.name,
        pronouns: body.pronouns || null,
        description: body.description || null,
        currentLocation: body.currentLocation || null,
        locationId,
        goals: body.goals || null,
        voice: tidyVoice(body.voice),
        relationship: body.relationship || null,
        isAlive: body.isAlive !== undefined ? body.isAlive : true,
        importance: body.importance || 1,
        gmNotes: body.gmNotes || null,
        threat: body.threat || null,
        impulses: body.impulses || [],
        moves: body.moves || [],
        factionId: body.factionId || null,
        factionRole,
        isDiscovered,
        },
      })
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error
      return NextResponse.json({ error: 'An NPC with that name already exists' }, { status: 409 })
    }

    return NextResponse.json({ npc }, { status: 201 })
  } catch (error) {
    console.error('Create NPC error:', error)
    return NextResponse.json(
      { error: 'Failed to create NPC' },
      { status: 500 }
    )
  }
}
