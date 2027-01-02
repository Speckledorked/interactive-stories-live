// src/app/api/campaigns/[id]/characters/[characterId]/route.ts
import { dataOf } from '@/lib/game/characterData'
import { withoutHiddenFeelings } from '@/lib/game/regard'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { deleteCharacter } from '@/lib/game/deletedCharacters'
import { UserRole } from '@prisma/client'
import { getUser } from '@/lib/auth'
import { validateStats } from '@/lib/game/advancement'
import { summarizeCapabilities } from '@/lib/game/capabilities'
import { summarizeDebts } from '@/lib/game/debts'
import { NPC_PLEDGE_SELECT, promisedForSheet } from '@/lib/game/npcPledges'
import { PLEDGE_SELECT, pledgesForSheet } from '@/lib/game/pledges'
import { loadPledgeEndings, loadPledgeNews } from '@/lib/game/pledgeNews'
import type { GeneratedCalendar } from '@/lib/game/calendar'
import { summarizeStandings } from '@/lib/game/standing'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { hasBeenInAScene, wordsProblem } from '@/lib/game/ownWords'
import { parseAdvancementTrack, rankLacks } from '@/lib/game/advancementTrack'
import { openPowers } from '@/lib/game/cardStarts'
import { rankChoices } from '@/lib/game/rankPowers'
import { isWordField } from '@/lib/game/wordLimits'
import { ensureContactNpcStubs } from '@/lib/wiki/contactNpcStubs'

// Fields the owning player can edit directly — cosmetic/narrative only.
// Everything mechanical (stats, harm, equipment, inventory, resources,
// perks, moves, experience, conditions, isAlive, currentLocation) is
// intentionally excluded: those only change through scene resolution
// (applyWorldUpdates), the world tick / consequence system, or a campaign
// admin. This is what stops a player from e.g. PATCHing their own harm to 0
// or inventing equipment via a raw API call — see the game-integrity
// discussion this was added for.
// Which fields those are, and how long: lib/game/wordLimits.ts.

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; characterId: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: campaignId, characterId } = params

    // Check membership
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json(
        { error: 'You are not a member of this campaign' },
        { status: 403 }
      )
    }

    // The advancement track lives on the CAMPAIGN, but a character's position
    // on it (advancementTier) and its slot fill (counted from capabilities)
    // are meaningless without it. Shipped alongside so every consumer of this
    // route can render progression — the snapshot modal could not, and showed
    // no rank at all, because the ladder was simply not in the payload.
    //
    // Fetched alongside the character rather than before it: the two lookups
    // are independent, so serialising them would add a round trip to every
    // character view for no reason.
    const [campaignRow, character] = await Promise.all([
      prisma.campaign.findUnique({
        where: { id: campaignId },
        select: {
          advancementTrack: true, universe: true, harmTheme: true, statLabels: true, calendarConfig: true,
          worldMeta: { select: { totalElapsedGameHours: true } },
        },
      }),
      prisma.character.findUnique({
        where: { id: characterId, campaignId },
        include: {
          capabilities: { include: { capability: true } },
          debts: { where: { status: 'OUTSTANDING' }, orderBy: { createdAt: 'asc' } },
          pledges: { orderBy: { createdAt: 'desc' }, take: 60, select: PLEDGE_SELECT },
          promisedTo: { orderBy: { createdAt: 'desc' }, take: 40, select: NPC_PLEDGE_SELECT },
          factionStandings: {
            include: { faction: { select: { name: true, isActive: true, isDiscovered: true } } }
          }
        }
      }),
    ])

    if (!character) {
      return NextResponse.json(
        { error: 'Character not found' },
        { status: 404 }
      )
    }

    // Knowledge-relative sheet: ship qualitative bands + hints only — raw
    // proficiency numbers and raw rows never leave the server (fog of war
    // applied to your own character). Debts ship in diegetic summary form.
    const { capabilities: capabilityRows, debts: debtRows, pledges: pledgeRows, promisedTo, factionStandings: standingRows, ...characterFields } = withoutHiddenFeelings(character)
    const capabilitySummary = summarizeCapabilities(capabilityRows)
    const debtSummary = summarizeDebts(debtRows)
    // Qualitative labels only; undiscovered/inactive factions filtered.
    const standingSummary = summarizeStandings(standingRows)

    const isAdmin = membership.role === UserRole.ADMIN
    const canEdit = character.userId === user.userId || isAdmin

    const track = parseAdvancementTrack(campaignRow?.advancementTrack)
    const unlocked = capabilityRows.filter((row) => row.state === 'UNLOCKED')
    const unsettled = canEdit && rankLacks(track, character.advancementTier, unlocked.map((row) => row.capability.domain))
      ? rankChoices(track, await openPowers(campaignId), unlocked.map((row) => row.capabilityId))
      : []

    // All campaign members can view any character in the campaign
    // (Editing is still restricted to owner/admin - see PATCH handler)
    return NextResponse.json({
      ...characterFields,
      capabilitySummary,
      debtSummary,
      canEdit,
      ...(unsettled.length > 0 ? { rankChoices: unsettled.map(({ id, name, description }) => ({ id, name, description })) } : {}),
      backstoryAddOnly: canEdit && !isAdmin && (await hasBeenInAScene(campaignId, characterId)),
      promises: [...pledgesForSheet(
        pledgeRows,
        campaignRow?.worldMeta?.totalElapsedGameHours ?? 0,
        (campaignRow?.calendarConfig as unknown as GeneratedCalendar) ?? null,
        // What somebody has heard is theirs alone (see knowledge/route.ts).
        canEdit
          ? await loadPledgeNews(campaignId, pledgeRows)
          : undefined,
        await loadPledgeEndings(campaignId, character.id)
      ), ...promisedForSheet(
        promisedTo, campaignRow?.worldMeta?.totalElapsedGameHours ?? 0,
        (campaignRow?.calendarConfig as unknown as GeneratedCalendar) ?? null
      )],
      standingSummary,
      // Nested rather than flattened: `advancementTrack` is the campaign's and
      // `advancementTier` is the character's, and merging them into one flat
      // object invites reading the ladder as something the character owns.
      // harmTheme rides along for the same reason: the snapshot modal
      // renders the campaign's name for the harm track, and without it
      // here every campaign silently fell back to the built-in wording
      // while looking perfectly healthy.
      campaign: {
        advancementTrack: campaignRow?.advancementTrack ?? null,
        universe: campaignRow?.universe ?? null,
        harmTheme: campaignRow?.harmTheme ?? null,
        statLabels: campaignRow?.statLabels ?? null,
      },
    })
  } catch (error) {
    console.error('Get character error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch character' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string; characterId: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: campaignId, characterId } = params
    const body = await request.json()

    // Check membership
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json(
        { error: 'You are not a member of this campaign' },
        { status: 403 }
      )
    }

    // Check character ownership or admin
    const character = await prisma.character.findUnique({
      where: { id: characterId, campaignId },
    })

    if (!character) {
      return NextResponse.json(
        { error: 'Character not found' },
        { status: 404 }
      )
    }

    const isAdmin = membership.role === UserRole.ADMIN

    if (character.userId !== user.userId && !isAdmin) {
      return NextResponse.json(
        { error: 'You can only update your own characters' },
        { status: 403 }
      )
    }

    // Identity fields are never client-writable, admin or not.
    delete body.id
    delete body.campaignId
    delete body.userId

    if (!isAdmin) {
      const disallowedFields = Object.keys(body).filter(
        (key) => !isWordField(key)
      )
      if (disallowedFields.length > 0) {
        return NextResponse.json(
          {
            error: `Players can't edit these fields directly: ${disallowedFields.join(', ')}. Mechanical stats/equipment/inventory change through play (scene resolution) or a campaign admin.`,
          },
          { status: 403 }
        )
      }
    }

    const addOnly = !isAdmin && 'backstory' in body && (await hasBeenInAScene(campaignId, characterId))
    for (const key of Object.keys(body).filter(isWordField)) {
      const problem = wordsProblem(key, body[key], character[key], addOnly)
      if (problem) return NextResponse.json({ error: problem }, { status: 400 })
      body[key] = body[key]?.trim() || null
    }

    // Validate stats if being updated (admin path only, given the check above)
    if (body.stats) {
      // #393: the budget is the starting total PLUS what this character
      // has already earned. Validating an advanced character's sheet
      // against the creation invariant rejected every legitimate edit to
      // a character who had ever grown — the same conflation that made
      // organic growth unreachable in the first place.
      const grantedIncreases =
        ((character.advancementLog as { totalStatIncreases?: number } | null)?.totalStatIncreases) ?? 0
      const validation = validateStats(body.stats as Record<string, number>, grantedIncreases)
      if (!validation.valid) {
        return NextResponse.json(
          { error: `Invalid stats: ${validation.error}` },
          { status: 400 }
        )
      }
    }

    // Update character
    const updatedCharacter = await prisma.character.update({
      where: { id: characterId },
      data: body,
    })

    // Auto-create NPCs for any NEW contacts added
    if (body.resources?.contacts && body.resources.contacts.length > 0) {
      const oldContacts = dataOf(character, 'resources')?.contacts || []
      const newContacts = body.resources.contacts.filter(
        (contact: string) => !oldContacts.includes(contact)
      )
      await ensureContactNpcStubs(campaignId, character.name, newContacts)
    }

    return NextResponse.json({ character: withoutHiddenFeelings(updatedCharacter) })
  } catch (error) {
    console.error('Update character error:', error)
    return NextResponse.json(
      { error: 'Failed to update character' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; characterId: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: campaignId, characterId } = params

    // Check membership
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json(
        { error: 'You are not a member of this campaign' },
        { status: 403 }
      )
    }

    // Check character ownership or admin
    const character = await prisma.character.findUnique({
      where: { id: characterId, campaignId },
      select: { userId: true },
    })

    if (!character) {
      return NextResponse.json(
        { error: 'Character not found' },
        { status: 404 }
      )
    }

    if (character.userId !== user.userId && membership.role !== UserRole.ADMIN) {
      return NextResponse.json(
        { error: 'You can only delete your own characters' },
        { status: 403 }
      )
    }

    // Out of play altogether, and kept whole so it can be put back.
    await deleteCharacter(characterId, user.userId)

    return NextResponse.json({ success: true, message: 'Character deleted successfully' })
  } catch (error) {
    console.error('Delete character error:', error)
    return NextResponse.json(
      { error: 'Failed to delete character' },
      { status: 500 }
    )
  }
}
