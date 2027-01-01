// src/app/api/campaigns/[id]/route.ts
// Get specific campaign details
// GET /api/campaigns/:id

import { withoutHiddenFeelings } from '@/lib/game/regard'
import { isValidTimeScale } from '@/lib/game/timeScale'
import { NextRequest, NextResponse } from 'next/server'
import { deleteMapPicture } from '@/lib/blob/mapPictureStorage'
import { prisma } from '@/lib/prisma'
import { visibleTo } from '@/lib/api/visibility'
import { requireAuth } from '@/lib/auth'
import { ErrorResponse } from '@/types/api'
import { Prisma, UserRole } from '@prisma/client'
import { asBelieved, onlyKnown, placesKnownTo } from '@/lib/game/placeKnowledge'
import { redactGmNotes, redactGmNotesList } from '@/lib/game/visibility'
import { liveInGameDate } from '@/lib/game/calendar'
import { liveGameHours } from '@/lib/game/cronHeartbeat'
import { isWorldSeeding } from '@/lib/lore/seedingGate'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { handleRouteError } from '@/lib/api/errors'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id

    // Check if user is a member of this campaign
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    const known = await placesKnownTo(campaignId, { userId: user.userId, role: membership.role })

    // Get campaign with all related data
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        worldMeta: true,
        characters: {
          include: {
            user: {
              select: { id: true, email: true, name: true }
            }
          }
        },
        // Fog of war (#94): the gate comes from lib/api/visibility.ts rather
        // than being re-decided here. An undiscovered NPC/faction must not
        // reach a non-admin's network response at all, not just have its
        // gmNotes stripped — and an admin sees everything so they can
        // manage it. Note clocks gate on the OPPOSITE polarity (isHidden),
        // which is exactly the detail visibleTo exists to stop each caller
        // having to remember.
        npcs: { where: visibleTo('npc', membership.role) },
        factions: { where: visibleTo('faction', membership.role) },
        locations: {
          where: { ...visibleTo('location', membership.role), ...onlyKnown(known) },
          orderBy: { name: 'asc' }
        },
        clocks: { where: visibleTo('clock', membership.role) },
        // Timeline events relation is named "timeline" in the schema
        timeline: {
          // Admin sees all events; others see only public ones
          where: membership.role === UserRole.ADMIN
            ? {}
            : { visibility: 'PUBLIC' },
          orderBy: { sessionDate: 'desc' },
          take: 20 // Last 20 events
        },
        scenes: {
          orderBy: { sceneNumber: 'desc' },
          take: 5, // Last 5 scenes
          include: {
            playerActions: {
              include: {
                character: true,
                user: {
                  select: { id: true, email: true, name: true }
                }
              }
            }
          }
        },
        memberships: {
          include: {
            user: {
              select: { id: true, email: true, name: true }
            }
          }
        }
      }
    })

    if (!campaign) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Campaign not found' },
        { status: 404 }
      )
    }

    // Fog of war: gmNotes is GM-only on every entity that carries it,
    // regardless of which entities a non-admin can otherwise see. Timeline
    // events additionally carry summaryGM — a PUBLIC event still passes the
    // visibility filter above while its GM-only annotation must not.
    // World-seeding play lock: this GET is what the campaign page polls
    // while the banner is up, so run the live check here — it self-heals a
    // stale flag and re-kicks a stuck import (see lib/lore/seedingGate.ts),
    // meaning players watching the page are themselves the retry loop.
    let pendingWorldSeed = campaign.pendingWorldSeed
    if (pendingWorldSeed) {
      pendingWorldSeed = await isWorldSeeding(campaignId)
    }

    const isAdmin = membership.role === UserRole.ADMIN
    const gameHours = liveGameHours(campaign.worldMeta, campaign.timeScaleHoursPerRealHour)
    const redactedCampaign = {
      ...campaign,
      pendingWorldSeed,
      // The date is derived here, not served from the stored column — see
      // liveInGameDate. This is the single boundary every player-facing
      // surface reads the campaign through, so overriding it once covers
      // the story view, the lobby and the sidebar together.
      worldMeta: campaign.worldMeta
        ? {
            ...redactGmNotes(campaign.worldMeta, isAdmin),
            totalElapsedGameHours: gameHours,
            currentInGameDate: liveInGameDate(campaign.calendarConfig, gameHours),
          }
        : campaign.worldMeta,
      characters: redactGmNotesList(campaign.characters, isAdmin).map(withoutHiddenFeelings).map((c) => ({
        ...c,
        // Their player has left, so they are in the world but not in play.
        away: !campaign.memberships.some((m) => m.userId === c.userId),
      })),
      scenes: campaign.scenes.map((scene) => ({
        ...scene,
        playerActions: scene.playerActions.map((action) => ({
          ...action,
          character: withoutHiddenFeelings(action.character),
        })),
      })),
      npcs: redactGmNotesList(campaign.npcs, isAdmin),
      factions: redactGmNotesList(campaign.factions, isAdmin),
      locations: redactGmNotesList(campaign.locations.map((l) => asBelieved(l, known)), isAdmin),
      clocks: redactGmNotesList(campaign.clocks, isAdmin),
      timeline: redactGmNotesList(campaign.timeline, isAdmin).map(e =>
        isAdmin ? e : { ...e, summaryGM: null }
      ),
    }

    return NextResponse.json({
      campaign: redactedCampaign,
      userRole: membership.role
    })
  } catch (error) {
    return handleRouteError(error, 'Get campaign error', 'Internal server error')
  }
}

// PATCH /api/campaigns/:id - Update campaign basic info
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id

    // Check if user is an admin of this campaign
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    if (membership.role !== UserRole.ADMIN) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Only admins can edit campaigns' },
        { status: 403 }
      )
    }

    const body = await request.json()
    const { title, description, universe, timeScaleHoursPerRealHour } = body

    // #370: "is this field present" and "is this field allowed to be empty"
    // are two different questions, and this gate used to answer both with
    // one expression — falsiness for title/description, `=== undefined` for
    // universe — while the assignments below all used `!== undefined`. Two
    // bugs fell out of the mismatch:
    //
    //   1. `{ description: '' }` was rejected as "nothing to update", so a
    //      description could never be cleared. `{ universe: '' }` cleared
    //      fine. Nothing said that difference was intended, because it
    //      wasn't — it was a `!` and a `=== undefined` sitting next to
    //      each other.
    //   2. Less obvious, and not in the issue: `{ title: '', description:
    //      'x' }` PASSED the gate (description is truthy, so the `&&` chain
    //      short-circuits) and then wrote `title = ''`, because the
    //      assignment only checked for undefined. An empty title was
    //      unreachable alone and reachable in company.
    //
    // Presence and emptiness are now separate checks, so each field states
    // its own rule.
    const provided = { title, description, universe, timeScaleHoursPerRealHour }
    if (Object.values(provided).every((v) => v === undefined)) {
      return NextResponse.json<ErrorResponse>(
        { error: 'At least one field must be provided' },
        { status: 400 }
      )
    }

    // A campaign needs a name. Rejected with its own message rather than
    // the generic "nothing to update", which misreported WHY the request
    // failed even when it happened to reject the right request.
    if (title !== undefined && (typeof title !== 'string' || title.trim() === '')) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Title cannot be empty' },
        { status: 400 }
      )
    }

    // How fast fiction time runs for this campaign, in in-game hours per
    // real hour. Admin-only, like every other field here.
    //
    // null is an explicit, meaningful value — "use the global default" —
    // so it is accepted and distinguished from the field being absent.
    // Zero and negatives are refused rather than stored: a zero freezes
    // this world's clock for good and a negative runs it backwards, and
    // neither is recoverable by the person who set it. The ceiling is a
    // guard against a typo costing a campaign a decade of fiction in an
    // afternoon.
    if (timeScaleHoursPerRealHour !== undefined && timeScaleHoursPerRealHour !== null) {
      const rate = Number(timeScaleHoursPerRealHour)
      if (!isValidTimeScale(rate)) {
        return NextResponse.json<ErrorResponse>(
          { error: 'Time scale must be a positive number of in-game hours per real hour, at most 720' },
          { status: 400 }
        )
      }
    }

    // Build update object with only provided fields. description and
    // universe may be cleared; both are optional prose about the campaign,
    // and "I deleted this and it silently didn't save" is the worse failure.
    const updateData: Prisma.CampaignUpdateInput = {}
    if (title !== undefined) updateData.title = title
    if (description !== undefined) updateData.description = description
    if (universe !== undefined) updateData.universe = universe
    if (timeScaleHoursPerRealHour !== undefined) {
      updateData.timeScaleHoursPerRealHour =
        timeScaleHoursPerRealHour === null ? null : Number(timeScaleHoursPerRealHour)
    }

    // Update the campaign
    const updatedCampaign = await prisma.campaign.update({
      where: { id: campaignId },
      data: updateData
    })

    return NextResponse.json({ campaign: updatedCampaign })
  } catch (error) {
    return handleRouteError(error, 'Update campaign error', 'Internal server error')
  }
}

// DELETE /api/campaigns/:id - Delete campaign
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request)
    const campaignId = params.id

    // Check if user is an admin of this campaign
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Not a member of this campaign' },
        { status: 403 }
      )
    }

    if (membership.role !== UserRole.ADMIN) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Only admins can delete campaigns' },
        { status: 403 }
      )
    }

    // Delete the campaign (cascade will handle all related data)
    const gone = await prisma.campaign.delete({
      where: { id: campaignId },
      select: { mapPicture: { select: { url: true } } },
    })
    if (gone.mapPicture) await deleteMapPicture(gone.mapPicture.url)

    return NextResponse.json({ success: true })
  } catch (error) {
    return handleRouteError(error, 'Delete campaign error', 'Internal server error')
  }
}
