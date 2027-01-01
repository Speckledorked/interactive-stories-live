// src/lib/game/campaignCreation.ts
// The business logic behind POST /api/campaigns, moved out of the route
// handler: two-stage AI world generation, the transaction that persists
// the campaign plus every world-scaffold row it seeds (archetypes,
// WorldMeta, membership, factions, move flavor, capability tree with
// prerequisites/shadow branches, fronts/clocks, NPCs, locations), and
// kicking off a creation-time canon lore import if one was requested. The
// route keeps auth, request-body validation (title/loreImport/template
// shape), and response formatting — this owns everything that runs once
// the request is known-valid.

import { prisma } from '@/lib/prisma'
import {
  CampaignTemplate,
  applyCampaignTemplate,
  createFactionsForCampaign,
  createNPCsForCampaign,
  createLocationsForCampaign,
} from '@/lib/templates/campaign-templates'
import { generateWorldFromTemplate, GeneratedCapability, GeneratedStatLabels, GeneratedFront, GeneratedNPC, GeneratedLocation } from '@/lib/ai/worldGenerator'
import { generateWorldExtras, GeneratedWorldExtras } from '@/lib/ai/worldExtras'
import { generateMoveFlavor, moveRows, GeneratedMoveFlavor } from '@/lib/ai/moveFlavor'
import { generateCalendar } from '@/lib/ai/calendarGenerator'
import { generateWorldRules, generatedRulesToWorldRules, GeneratedWorldRule } from '@/lib/ai/worldRulesGenerator'
import { DEFAULT_CALENDAR, formatInGameDate, type GeneratedCalendar } from '@/lib/game/calendar'
import type { Prisma } from '@prisma/client'
import { playStyleFor, type PlayStyleKey } from './playStyles'
import { slugifyCapabilityKey, resolvePrerequisiteLinks } from '@/lib/game/capabilities'
import { kickLoreImportJob } from '@/lib/lore/loreQueue'
import { clearPendingWorldSeed } from '@/lib/lore/reseedWorld'
import { kickCampaignHeroImage } from '@/lib/game/campaignHeroImage'
import { readAbilities, readAttributes } from '@/lib/ai/worldIdentity'
import { chartWorld } from '@/lib/game/worldMap/chart'

export interface ValidatedLoreImport {
  sourceType: 'URL' | 'WIKI' | 'PASTE'
  sourceUrl: string | null
  rawText: string | null
  sourceTitle: string | null
}

/**
 * #490: everything the two generation stages produce, in one object.
 *
 * Exists so a fork can hand creation a world that has ALREADY been
 * generated — by whoever published it — and skip straight to seeding. The
 * expensive part of making a world is paid for once, by its author, and
 * every fork after that is instant and costs nothing.
 *
 * Deliberately the exact shape of the generation OUTPUT rather than a
 * tidier format of its own: a fork then replays the ordinary creation path
 * instead of going through a second seeding implementation that would drift
 * from it. Every field is optional for the same reason the live path
 * tolerates each one failing — a world missing its move flavour still
 * works, it just reads more generically.
 */
export interface PreGeneratedWorld {
  worldSeed?: string
  factions?: NonNullable<Awaited<ReturnType<typeof generateWorldFromTemplate>>>['factions']
  capabilities?: GeneratedCapability[]
  statLabels?: GeneratedStatLabels
  fronts?: GeneratedFront[]
  worldExtras?: GeneratedWorldExtras | null
  moveFlavor?: GeneratedMoveFlavor[] | null
  calendar?: GeneratedCalendar | null
  worldRules?: GeneratedWorldRule[] | null
  playStyle?: PlayStyleKey
  /** The map's named waters, when the world comes with its map drawn. */
  seas?: unknown[]
  worldName?: string
}

export interface CreateCampaignInput {
  title: string
  description?: string
  initialWorldSeed?: string
  resolvedUniverse: string
  resolvedSystemPrompt: string
  template: CampaignTemplate | null
  validatedLore: ValidatedLoreImport | null
  userId: string
  /** The creator's own choice. Absent means use the one that suits the world. */
  playStyle?: PlayStyleKey
  /** Absent means yes. */
  openingQuest?: boolean
  /**
   * #493: called as each phase begins, so the creation job can record which
   * one is running and the modal can say something truer than "Building
   * your world...". Optional and best-effort — reporting progress must
   * never be able to fail a creation, so every call is swallowed.
   *
   * Phases, in order: WORLD (the first model call), DETAILS (the four
   * parallel ones), SEEDING (the transaction).
   */
  onStage?: (stage: 'WORLD' | 'DETAILS' | 'SEEDING') => Promise<void> | void
  /**
   * #490: a world that has already been generated (a fork of a published
   * one). When present BOTH model stages are skipped entirely and seeding
   * runs against this instead — no provider calls, nothing billed, and a
   * fork that lands in about as long as the transaction takes.
   */
  preGenerated?: PreGeneratedWorld
}

/** The live first-stage call, with its log line. Split out only so the
 *  pre-generated branch above reads as one expression. */
async function generateWorldFromTemplateLogged(
  ...args: Parameters<typeof generateWorldFromTemplate>
): ReturnType<typeof generateWorldFromTemplate> {
  console.log('🌍 Generating world context (factions, capabilities, stat labels, fronts)...')
  return generateWorldFromTemplate(...args)
}

export async function createCampaign(input: CreateCampaignInput) {
  const { title, description, initialWorldSeed, resolvedUniverse, resolvedSystemPrompt, template, validatedLore, userId, onStage, preGenerated } = input

  // Swallowed on purpose: a progress report that throws would fail a
  // creation that was otherwise going fine, which trades the actual
  // deliverable for a status line about it.
  const reportStage = async (stage: 'WORLD' | 'DETAILS' | 'SEEDING') => {
    try {
      await onStage?.(stage)
    } catch (error) {
      console.error(`Failed to report creation stage ${stage} (non-critical):`, error)
    }
  }

  // Generate factions, the capability scaffold, and stat labels with AI
  // regardless of whether the user wrote their own world seed — writing
  // "what's happening when the story begins" and wanting AI-generated
  // factions/essences/etc are independent choices, not one or the other.
  // Only the world_seed TEXT itself defers to the user's own if they gave
  // one; everything else generated still applies on top of it.
  let resolvedWorldSeed = initialWorldSeed || ''
  let generatedFactions: NonNullable<Awaited<ReturnType<typeof generateWorldFromTemplate>>>['factions'] | undefined
  let generatedCapabilities: GeneratedCapability[] | undefined
  let generatedStatLabels: GeneratedStatLabels | undefined
  let generatedFronts: GeneratedFront[] | undefined
  let generatedNpcs: GeneratedNPC[] | undefined
  let generatedLocations: GeneratedLocation[] | undefined

  await reportStage('WORLD')
  // #490: a fork arrives with its world already generated, so no model call
  // happens here. Shaped exactly like what generateWorldFromTemplate
  // returns, so everything downstream — the fallback branches included — is
  // the identical code path rather than a parallel one.
  // What people here are measured by and can learn gets a reading of its own.
  // With a wiki on the way it waits for that (lore/reseedWorld.ts).
  const brief = { title, description: description || null, universe: template?.universe ?? resolvedUniverse }
  const identity = preGenerated || validatedLore ? null : Promise.all([readAttributes(brief, []), readAbilities(brief, [])])
  const generated = preGenerated
    ? {
        worldSeed: preGenerated.worldSeed ?? '',
        factions: preGenerated.factions ?? [],
        capabilities: preGenerated.capabilities ?? [],
        statLabels: preGenerated.statLabels,
        fronts: preGenerated.fronts ?? [],
        playStyle: preGenerated.playStyle,
      }
    : await generateWorldFromTemplateLogged(
        template?.id || null,
        title,
        description || '',
        template ? undefined : resolvedUniverse,
        initialWorldSeed || undefined
      )
  const [attributes, abilities] = (await identity) ?? []
  if (generated) {
    if (!initialWorldSeed) resolvedWorldSeed = generated.worldSeed
    generatedFactions = generated.factions
    generatedCapabilities = generated.capabilities
    generatedStatLabels = generated.statLabels
    generatedFronts = generated.fronts
    console.log(`✅ World generated: ${generated.factions.length} unique factions, ${generated.fronts.length} fronts`)
  } else if (!initialWorldSeed) {
    // AI failed and the user didn't write their own — fall back to
    // template defaults (or blank for custom).
    resolvedWorldSeed = template?.initialWorldSeed || ''
    console.log('⚠️ World generation failed, using fallback defaults')
  }

  if (attributes) generatedStatLabels = attributes.labels
  if (abilities) generatedCapabilities = abilities

  const playStyle = playStyleFor(input.playStyle ?? generated?.playStyle)

  // Second-stage generation: origin archetype cards, the corruption
  // theme, and notable NPCs/locations, grounded in the factions/
  // capabilities generated above. A separate call from the one above on
  // purpose — that one is already at its own token budget, and cramming
  // more into it risks truncating its JSON response, which would zero
  // out factions/capabilities/fronts too, not just this stage's content.
  // Fail-open — a campaign without these still works (blank creation
  // wizard, no corruption track, wiki without NPCs/locations until play
  // introduces them).
  let worldExtras: GeneratedWorldExtras | null = null
  let generatedMoveFlavor: GeneratedMoveFlavor[] | null = null
  let generatedCalendar: GeneratedCalendar | null = null
  let generatedWorldRules: GeneratedWorldRule[] | null = null
  await reportStage('DETAILS')
  if (preGenerated) {
    // #490: same assignments the live branch makes below, taken from the
    // snapshot instead of from four model calls.
    worldExtras = preGenerated.worldExtras ?? null
    generatedMoveFlavor = preGenerated.moveFlavor ?? null
    generatedCalendar = preGenerated.calendar ?? null
    generatedWorldRules = preGenerated.worldRules ?? null
    if (worldExtras) {
      generatedNpcs = worldExtras.npcs
      generatedLocations = worldExtras.locations
    }
  } else {
  try {
    // Independent calls, run together: move flavor doesn't need factions/
    // capabilities as input (only stat labels), the calendar needs
    // neither, and world rules (Phase 4 semantic invariants) only needs
    // the same title/description/universe every other call here already
    // has — see lib/ai/moveFlavor.ts's doc comment for why these are
    // separate calls rather than folded into worldExtras.
    const [extrasResult, moveFlavorResult, calendarResult, worldRulesResult] = await Promise.all([
      generateWorldExtras(
        title,
        description || '',
        resolvedUniverse,
        (generatedFactions || []).map(f => ({ name: f.name, description: f.description })),
        generatedCapabilities || [],
        generatedStatLabels
      ),
      generateMoveFlavor(title, description || '', resolvedUniverse, generatedStatLabels, undefined, playStyle.moves),
      generateCalendar(title, description || '', resolvedUniverse),
      generateWorldRules(title, description || '', resolvedUniverse),
    ])
    worldExtras = extrasResult
    generatedMoveFlavor = moveFlavorResult
    generatedCalendar = calendarResult
    generatedWorldRules = worldRulesResult
    if (worldExtras) {
      generatedNpcs = worldExtras.npcs
      generatedLocations = worldExtras.locations
    }
  } catch (extrasError) {
    console.error('World extras generation failed (non-critical):', extrasError)
  }
  }

  // Unlike worldExtras/moveFlavor, a calendar is never optional — every
  // campaign needs *some* calendar for formatInGameDate's math to work.
  // DEFAULT_CALENDAR is the same generic, unthemed fallback used when a
  // pre-existing campaign's lazy backfill also fails to generate one (see
  // lib/game/calendarBackfill.ts).
  const resolvedCalendar = generatedCalendar || DEFAULT_CALENDAR

  await reportStage('SEEDING')

  // Create campaign, world meta, membership, and template data in one transaction
  const campaign = await prisma.$transaction(async (tx) => {
    const newCampaign = await tx.campaign.create({
      data: {
        title,
        description,
        universe: resolvedUniverse,
        aiSystemPrompt: resolvedSystemPrompt,
        initialWorldSeed: resolvedWorldSeed,
        playStyle: playStyle.key,
        openingQuest: input.openingQuest,
        ...(preGenerated?.seas ? { mapSeas: preGenerated.seas as Prisma.InputJsonValue } : {}),
        worldName: preGenerated?.worldName,
        statLabels: (generatedStatLabels as object | undefined) || undefined,
        // Null is meaningful: this universe has no power-at-a-cost
        // concept, so the corruption track stays disabled.
        corruptionTheme: (worldExtras?.corruptionTheme as object | undefined) || undefined,
        // Undefined, not null, when the generator declined: a null would
        // persist "this world named its harm track nothing", which is not a
        // thing. Absent means the built-in wording stands in.
        harmTheme: (worldExtras?.harmTheme as object | undefined) || undefined,
        // Same generator, same null-is-an-answer rule: a universe with no
        // rank ladder and no slot groups renders no advancement UI at all.
        //
        // This line is the whole feature. The generator produced the track
        // and every reader was wired for it, but creation dropped it here,
        // so EVERY campaign — new ones included — had a null column and the
        // sheet correctly rendered nothing. A "generated once at creation"
        // column that creation does not write is permanently null, and the
        // null is indistinguishable from the honest "this world has no
        // ranks" answer, which is exactly why nothing looked broken.
        advancementTrack: (worldExtras?.advancementTrack as object | undefined) || undefined,
        // Never null for a campaign created after this shipped — see
        // resolvedCalendar above.
        calendarConfig: resolvedCalendar as object,
        // Integrity Engine Phase 4 semantic-invariant verdicts. Null is
        // meaningful and safe here too — every semantic check just runs
        // unconditionally, same as before this column existed. If canon
        // arrives later (validatedLore below), reseedWorldFromLore's fresh
        // mode regenerates this from the real imported lore instead of
        // this provisional, title/description-only guess.
        worldRules: (generatedWorldRules && generatedWorldRules.length > 0
          ? (generatedRulesToWorldRules(generatedWorldRules, 1) as object)
          : undefined),
        // Canon lore was provided: lock play until the import finishes
        // and the auto-reseed replaces this provisional world (see
        // lib/lore/seedingGate.ts).
        pendingWorldSeed: Boolean(validatedLore),
        // #13: which static template this came from, if any — lets
        // characters/route.ts apply the template's starting-Debt
        // scaffolding when each character joins (Debts need a real
        // characterId, unavailable at campaign creation).
        templateId: template?.id
      }
    })

    // Origin archetype cards — ready-to-play entry points into this
    // world (see lib/ai/worldExtras.ts and the character creation form).
    if (worldExtras && worldExtras.archetypes.length > 0) {
      await tx.campaignArchetype.createMany({
        data: worldExtras.archetypes.map(a => ({
          campaignId: newCampaign.id,
          name: a.name,
          description: a.description,
          originFamiliarity: a.originFamiliarity,
          suggestedStats: (a.suggestedStats as object | null) || undefined,
          startingGear: (a.startingGear as object | null) || undefined,
          startingTie: (a.startingTie as object | null) || undefined,
          backstoryPrompts: a.backstoryPrompts,
          glimpseCapabilityKeys: a.glimpseCapabilityKeys,
          // A world shared before cards had these carries neither.
          startingTier: a.startingTier ?? null,
          startingCapabilityKeys: a.startingCapabilityKeys ?? [],
        }))
      })
      console.log(`🎭 Seeded ${worldExtras.archetypes.length} origin archetypes`)
    }

    await tx.worldMeta.create({
      data: {
        campaignId: newCampaign.id,
        currentTurnNumber: 1,
        currentInGameDate: formatInGameDate(0, resolvedCalendar).display,
        lastRealTimeTickAt: new Date(), // the clock starts now
        otherMeta: {}
      }
    })

    await tx.campaignMembership.create({
      data: {
        userId,
        campaignId: newCampaign.id,
        role: 'ADMIN'
      }
    })

    // Apply template factions (AI-generated factions if available).
    // Template-less/custom-universe campaigns still get their AI-generated
    // factions persisted directly — factions aren't a template-only concept.
    if (template) {
      await applyCampaignTemplate(
        newCampaign.id, template.id, tx, generatedFactions,
        Boolean(generatedCapabilities && generatedCapabilities.length > 0),
        Boolean(generatedFronts && generatedFronts.length > 0)
      )
    } else if (generatedFactions && generatedFactions.length > 0) {
      await createFactionsForCampaign(newCampaign.id, tx, generatedFactions)
      console.log(`✅ Persisted ${generatedFactions.length} AI-generated factions (no template)`)
    }

    // Per-campaign move flavor (see lib/ai/moveFlavor.ts) — every campaign
    // gets this, templated or not, unlike the retired per-template
    // defaultMoves. Absence (no API key, generation failed) just means
    // resolution.ts falls back to each move's own generic display text.
    if (generatedMoveFlavor && generatedMoveFlavor.length > 0) {
      await tx.move.createMany({ data: moveRows(newCampaign.id, generatedMoveFlavor, playStyle.moves) })
      console.log(`🎲 Flavored ${generatedMoveFlavor.length} moves for "${title}"`)
    }

    // Knowledge-relative sheets: persist the universe's capability
    // scaffold — the learnable systems characters will discover through
    // the fiction. Duplicated keys within one generation collapse via
    // skipDuplicates rather than failing the whole campaign create.
    if (generatedCapabilities && generatedCapabilities.length > 0) {
      await tx.campaignCapability.createMany({
        data: generatedCapabilities.map(c => ({
          campaignId: newCampaign.id,
          key: slugifyCapabilityKey(c.name),
          name: c.name,
          description: c.description || null,
          domain: c.domain,
          tier: c.tier,
          isSecret: c.isSecret
        })),
        skipDuplicates: true
      })
      console.log(`📖 Seeded ${generatedCapabilities.length} capability nodes`)

      // Prerequisite tree (#82): generation names each deeper art's
      // prerequisite, which can only be resolved to a parentId once every
      // node exists. Links that don't resolve (wrong domain, not lower
      // tier, name doesn't exist) are dropped by resolvePrerequisiteLinks
      // and those nodes stay roots — a bad prerequisite costs the tree an
      // edge, never the campaign its scaffold.
      const prereqLinks = resolvePrerequisiteLinks(
        generatedCapabilities.map(c => ({
          key: slugifyCapabilityKey(c.name),
          name: c.name,
          domain: c.domain,
          tier: c.tier,
          requires: c.requires,
        }))
      )
      if (prereqLinks.length > 0) {
        const nodes = await tx.campaignCapability.findMany({
          where: { campaignId: newCampaign.id },
          select: { id: true, key: true },
        })
        const idByKey = new Map(nodes.map(n => [n.key, n.id]))
        // #372: edges, not a parent column — a node may need several.
        // createMany with skipDuplicates rather than a write per link: the
        // unique index already rejects a repeat, and a generated scaffold
        // naming the same prerequisite twice should cost one skipped row,
        // not the whole campaign's capability tree.
        const edges = prereqLinks
          .map((link) => ({
            capabilityId: idByKey.get(link.key),
            prerequisiteCapabilityId: idByKey.get(link.prerequisiteKey),
          }))
          .filter((e): e is { capabilityId: string; prerequisiteCapabilityId: string } =>
            Boolean(e.capabilityId && e.prerequisiteCapabilityId)
          )
        if (edges.length > 0) {
          await tx.capabilityPrerequisite.createMany({ data: edges, skipDuplicates: true })
        }
        const linked = edges.length
        console.log(`🌳 Linked ${linked} capability prerequisites`)
      }

      // Shadow branches: in a universe WITH a corruption theme, the
      // scaffold's secret nodes are its forbidden arts — unlockable only
      // by characters carrying enough corruption marks (tier = marks
      // required; see shadowUnlockBlocked). Only generation-time secrets
      // qualify: nodes discovered mid-story are born isSecret without
      // being forbidden, which is exactly why isShadow is its own flag.
      if (worldExtras?.corruptionTheme) {
        const shadowed = await tx.campaignCapability.updateMany({
          where: { campaignId: newCampaign.id, isSecret: true },
          data: { isShadow: true }
        })
        if (shadowed.count > 0) {
          console.log(`🌑 Marked ${shadowed.count} secret capability nodes as shadow branches`)
        }
      }
    }

    // Universal front-style threats (#13's concept, generated for EVERY
    // campaign now — template or not): a ticking danger clock the world
    // already opens with, grounded in canon when lore was imported.
    // relatedFactionId, deliberately NOT sourceFactionId — see the schema
    // comment on Clock — so completion gets the generic flavor-text event
    // instead of being mistaken for a tracked faction ambition.
    if (generatedFronts && generatedFronts.length > 0) {
      for (const front of generatedFronts) {
        let relatedFactionId: string | undefined
        if (front.sourceFactionName) {
          const faction = await tx.faction.findFirst({
            where: { campaignId: newCampaign.id, name: { equals: front.sourceFactionName, mode: 'insensitive' } },
            select: { id: true },
          })
          relatedFactionId = faction?.id
        }
        await tx.clock.create({
          data: {
            campaignId: newCampaign.id,
            name: front.name,
            description: front.description,
            category: front.category,
            maxTicks: front.maxTicks,
            consequence: front.consequence,
            relatedFactionId,
          },
        })
      }
      console.log(`⏰ Seeded ${generatedFronts.length} AI-generated front-style threats`)
    }

    // Notable NPCs and locations: previously nothing seeded these at
    // creation, so the wiki stayed empty of characters/places (only
    // factions/fronts existed) until actual play introduced anyone —
    // even on a campaign built from a full lore import. factionName/
    // ownerFactionName resolve against the factions just created above.
    if (generatedNpcs && generatedNpcs.length > 0) {
      await createNPCsForCampaign(newCampaign.id, tx, generatedNpcs)
      console.log(`🧑‍🤝‍🧑 Seeded ${generatedNpcs.length} AI-generated NPCs`)
    }
    if (generatedLocations && generatedLocations.length > 0) {
      await createLocationsForCampaign(newCampaign.id, tx, generatedLocations)
      console.log(`🗺️ Seeded ${generatedLocations.length} AI-generated locations`)
    }

    return newCampaign
  })

  // A world from a wiki is charted from its lore once that is in, and a copy
  // of a published one brings its map along.
  if (!validatedLore && !preGenerated) {
    await chartWorld(campaign.id, 'new').catch(err => console.error('Charting the new world failed (non-critical):', err))
  }

  // Cosmetic, non-blocking: never await this into the response — a slow
  // or failed hero image must never delay or fail campaign creation. Any
  // failure (no API key, generation error) just leaves heroImageStatus
  // 'FAILED', and CampaignHero renders its plain gradient background
  // either way. See campaignHeroImage.ts for why this goes through a
  // self-fetch kick rather than a bare unawaited call.
  kickCampaignHeroImage(campaign.id).catch(err => console.error('Hero image kick failed:', err))

  // Kick off the canon import AFTER the campaign exists. The kick has a
  // short delivery timeout, so this doesn't hold the response long; when
  // the import completes, the worker reseeds the provisional world above
  // from canon automatically.
  if (validatedLore) {
    try {
      const loreJob = await prisma.loreImportJob.create({
        data: {
          campaignId: campaign.id,
          sourceType: validatedLore.sourceType,
          sourceUrl: validatedLore.sourceUrl,
          sourceTitle: validatedLore.sourceTitle,
          rawText: validatedLore.rawText,
          autoReseedOnComplete: true,
        },
      })
      await kickLoreImportJob(loreJob.id)
      console.log(`📚 Creation-time lore import ${loreJob.id} started (auto-reseed on completion)`)
    } catch (loreError) {
      // The campaign is already created and fully playable on its
      // provisional world — a failed import start must not fail creation,
      // and must not leave the play lock behind.
      console.error('Failed to start creation-time lore import:', loreError)
      await clearPendingWorldSeed(campaign.id).catch(() => {})
    }
  }

  return campaign
}
