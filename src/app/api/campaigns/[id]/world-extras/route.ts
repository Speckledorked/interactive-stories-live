// src/app/api/campaigns/[id]/world-extras/route.ts
// Backfill origin archetypes + the corruption theme for an EXISTING
// campaign. New campaigns get these at creation (see campaigns/route.ts);
// campaigns created before that feature existed — or whose generation
// failed — can opt in here from the admin panel instead of being
// permanently locked out. Runs the same generator against the campaign's
// real current factions/capabilities/stat labels.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { generateWorldExtras } from '@/lib/ai/worldExtras'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { requireCampaignAdmin } from '@/lib/db/campaignAccess'

export const maxDuration = 60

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
    const adminCheck = await requireCampaignAdmin(user.userId, campaignId, 'Only campaign admins can generate world extras')
    if ('response' in adminCheck) return adminCheck.response

    const rateLimit = await checkRateLimit(
      user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds
    )
    if (!rateLimit.allowed) return rateLimitExceededResponse(rateLimit)

    const [campaign, factions, capabilities, existingArchetypes] = await Promise.all([
      prisma.campaign.findUnique({ where: { id: campaignId } }),
      prisma.faction.findMany({
        where: { campaignId, isActive: true },
        select: { name: true, description: true },
      }),
      prisma.campaignCapability.findMany({
        where: { campaignId },
        select: { name: true, description: true, domain: true, tier: true, isSecret: true },
      }),
      prisma.campaignArchetype.count({ where: { campaignId } }),
    ])
    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
    }

    // Idempotence: this is a backfill, not a re-roll. A campaign with
    // nothing left to fill just gets told so — regenerating would silently
    // replace cards players may have already built characters from.
    //
    // The guard is a list, not a hardcoded pair. It used to read
    // `existingArchetypes > 0 && campaign.corruptionTheme`, and when the
    // advancement track became a third backfillable field that stale
    // condition short-circuited BEFORE the new backfill below could run —
    // so a campaign with archetypes and a theme could never acquire a
    // track, which is precisely the lock-out this route exists to undo.
    // Adding a fourth field means adding a line here; forgetting to means
    // the same silent regression, so the shape is now uniform enough that
    // the omission is visible.
    const missing = [
      existingArchetypes === 0 && 'archetypes',
      !campaign.corruptionTheme && 'corruption theme',
      !campaign.advancementTrack && 'advancement track',
    ].filter(Boolean) as string[]
    if (missing.length === 0) {
      return NextResponse.json({
        error: 'This campaign already has archetypes, a corruption theme and an advancement track.',
      }, { status: 409 })
    }

    const extras = await generateWorldExtras(
      campaign.title,
      campaign.description || '',
      campaign.universe || 'Original',
      factions.map(f => ({ name: f.name, description: f.description || '' })),
      capabilities.map(c => ({
        name: c.name,
        description: c.description || '',
        domain: c.domain,
        tier: c.tier,
        isSecret: c.isSecret,
      })),
      (campaign.statLabels as any) || undefined
    )
    if (!extras) {
      return NextResponse.json({ error: 'Generation failed — try again in a moment' }, { status: 502 })
    }

    let archetypesCreated = 0
    if (existingArchetypes === 0 && extras.archetypes.length > 0) {
      const created = await prisma.campaignArchetype.createMany({
        data: extras.archetypes.map(a => ({
          campaignId,
          name: a.name,
          description: a.description,
          originFamiliarity: a.originFamiliarity,
          suggestedStats: (a.suggestedStats as object | null) || undefined,
          startingGear: (a.startingGear as object | null) || undefined,
          startingTie: (a.startingTie as object | null) || undefined,
          backstoryPrompts: a.backstoryPrompts,
          glimpseCapabilityKeys: a.glimpseCapabilityKeys,
        })),
      })
      archetypesCreated = created.count
    }

    // Backfill the advancement track too, on the same terms as the theme:
    // only when absent, never a re-roll over one a campaign already has.
    let advancementTrackSet = false
    if (!campaign.advancementTrack && extras.advancementTrack) {
      await prisma.campaign.update({
        where: { id: campaignId },
        data: { advancementTrack: extras.advancementTrack as object },
      })
      advancementTrackSet = true
    }

    // Campaigns predating harmTheme get one here. No capability side
    // effects to mirror: naming the harm track changes wording, not rules,
    // which is the whole reason this backfill is safe to run on a world
    // already in play.
    if (!campaign.harmTheme && extras.harmTheme) {
      await prisma.campaign.update({
        where: { id: campaignId },
        data: { harmTheme: extras.harmTheme as object },
      })
    }

    let corruptionThemeSet = false
    if (!campaign.corruptionTheme && extras.corruptionTheme) {
      await prisma.campaign.update({
        where: { id: campaignId },
        data: { corruptionTheme: extras.corruptionTheme as object },
      })
      corruptionThemeSet = true

      // Same rule as campaign creation: with a corruption theme in play,
      // the scaffold's secret nodes become the world's forbidden (shadow)
      // arts. A backfill can't tell generation-time secrets from mid-story
      // is_new discoveries (both are just isSecret rows by now) — accepted:
      // this only runs once, on campaigns predating the corruption system.
      await prisma.campaignCapability.updateMany({
        where: { campaignId, isSecret: true },
        data: { isShadow: true },
      })
    }

    return NextResponse.json({
      archetypesCreated,
      corruptionThemeSet,
      // null from the generator means "this universe has no such concept"
      // — a real answer, distinct from generation failing.
      corruptionThemeName: extras.corruptionTheme?.name ?? null,
      advancementTrackSet,
      // Reported separately from `advancementTrackSet` for the same reason:
      // "the generator said this world has no ranks" and "nothing was
      // written" are the same false, and only one of them is a problem.
      advancementTierCount: extras.advancementTrack?.tiers.length ?? null,
      // ...and 'declined' vs 'unusable' splits that false in two again. A
      // universe with no rank ladder is a real answer; a missing or malformed
      // advancement_track is a generation failure that would otherwise be
      // reported to the operator AS that real answer, leaving them to believe
      // a fact about their world that nobody actually established.
      advancementTrackOutcome: extras.advancementTrackOutcome,
    })
  } catch (error) {
    console.error('World extras backfill error:', error)
    return NextResponse.json({ error: 'Failed to generate world extras' }, { status: 500 })
  }
}
