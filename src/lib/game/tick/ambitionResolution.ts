// src/lib/game/tick/ambitionResolution.ts
// Resolve completed ambition clocks (see ambitionTick.ts) into a real
// faction outcome — win or lose, deterministically — instead of the generic
// flavor-text completion event checkAndResolveCompletedClocks would
// otherwise produce for them. Called from worldTurn.ts's runWorldTurn
// before offscreen event generation, so the world summary the AI sees
// already reflects the real outcome.

import { FactionGoal } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { WorldChange, clamp, findRivalIds } from './types'
import { TIE_INCLUDE, factionTies } from '../tieGraph'
import { decideAmbitionOutcome, decideAgendaContinuation, buildAgendaContinuationName, AMBITION_SHAPES } from './ambitionTick'
import { parseBeliefVector } from './beliefTick'
import { decideTerritoryClaim } from './territory'
import { AdjacencyEdge } from '../worldGraph'
import { persistWorldEvents } from './worldEventLog'
import { contestOver } from './causes'
import { logSignificantChanges } from './historyLog'
import type { SimTurn } from '@/lib/game/turnClock'
import { clockEventTitle } from '../clockEventTitle'

export async function resolveCompletedAmbitions(
  campaignId: string,
  // #437: the SIMULATION turn — one phase of a world turn.
  currentTurn: SimTurn,
  completedAmbitionClocks: any[],
  inGameDayNumber?: number
) {
  const changes: WorldChange[] = []

  for (const clock of completedAmbitionClocks) {
    const faction = await prisma.faction.findUnique({ where: { id: clock.sourceFactionId! }, include: TIE_INCLUDE })
    // A faction that collapsed before its ambition resolved is no longer
    // around to receive the outcome — nothing to apply it to.
    if (!faction || !faction.isActive) continue

    const target = clock.targetFactionId
      ? await prisma.faction.findUnique({ where: { id: clock.targetFactionId } })
      : null

    // #227: resolve using the goal this clock was actually spawned to
    // pursue, not faction.goal read fresh here — belief drift (tickBeliefDrift
    // -> tickFactions, both earlier in this same tick's runWorldTick pass)
    // may already have overridden faction.goal by the time this runs, which
    // would otherwise flavor/categorize a completed EXPAND campaign as if it
    // were the faction's new ENRICH goal. Falls back to faction.goal for
    // clocks created before Clock.goal existed.
    const ambitionGoal: FactionGoal = clock.goal ?? faction.goal

    const outcome = decideAmbitionOutcome({
      factionId: faction.id,
      clockId: clock.id,
      factionName: faction.name,
      goal: ambitionGoal,
      resources: faction.resources,
      military: faction.military,
      targetFactionName: target?.isActive ? target.name : undefined,
      // The ambition's goal drifted off the faction's LIVE goal by
      // resolution time (see the #227 note above) — the faction's heart
      // isn't fully in it anymore, so the path to success is harder.
      // Legacy clocks with no stored goal (null or undefined) read
      // faction.goal here and can never drift by definition.
      goalDriftedMidClock: clock.goal != null && clock.goal !== faction.goal,
    })

    const newResources = clamp(faction.resources + outcome.resourceDelta, 0, 100)
    const newStability = clamp(faction.stability + outcome.stabilityDelta, 0, 100)
    const newMilitary = clamp(faction.military + outcome.militaryDelta, 0, 100)
    const newThreatLevel = clamp(faction.threatLevel + outcome.threatLevelDelta, 1, 5)

    await prisma.faction.update({
      where: { id: faction.id },
      data: {
        resources: newResources,
        stability: newStability,
        military: newMilitary,
        threatLevel: newThreatLevel,
      },
    })

    // First, so that everything it brought about can point back at it.
    changes.push({
      entityType: 'FACTION',
      entityId: faction.id,
      entityName: faction.name,
      campaignId,
      field: 'ambitionResolved',
      previousValue: 'pending',
      newValue: outcome.success ? 'succeeded' : 'failed',
      reason: outcome.consequenceText,
      significant: true,
      importance: 'MAJOR',
      relatedIds: [clock.id],
    })

    // Apply the other side of a successful DESTABILIZE_RIVAL — the named
    // rival actually takes the damage, not just a line in the acting
    // faction's flavor text.
    if (target?.isActive && (outcome.targetStabilityDelta !== 0 || outcome.targetResourceDelta !== 0)) {
      const targetNewStability = clamp(target.stability + outcome.targetStabilityDelta, 0, 100)
      const targetNewResources = clamp(target.resources + outcome.targetResourceDelta, 0, 100)

      await prisma.faction.update({
        where: { id: target.id },
        data: { stability: targetNewStability, resources: targetNewResources },
      })

      changes.push({
        entityType: 'FACTION',
        entityId: target.id,
        entityName: target.name,
        campaignId,
        field: 'ambitionTargeted',
        previousValue: 'stable',
        newValue: 'undermined',
        reason: `${target.name} was undermined by ${faction.name}'s scheme, weakening its stability and resources`,
        significant: true,
        importance: 'NORMAL',
        relatedIds: [faction.id],
      })

      // A successful scheme also puts one of the rival's holdings in play —
      // the foothold that lets a later EXPAND conquer it (see territory.ts).
      const targetHolding = await prisma.location.findFirst({
        where: { campaignId, ownerFactionId: target.id, isContested: false },
        orderBy: { name: 'asc' },
      })
      if (targetHolding) {
        await prisma.location.update({ where: { id: targetHolding.id }, data: { isContested: true } })
        changes.push({
          entityType: 'FACTION',
          entityId: target.id,
          entityName: target.name,
          campaignId,
          field: 'territoryContested',
          previousValue: targetHolding.name,
          newValue: `${targetHolding.name} (contested)`,
          reason: `${faction.name}'s scheme has destabilized ${target.name}'s hold on ${targetHolding.name}`,
          significant: true,
          importance: 'MAJOR',
          relatedIds: [targetHolding.id, faction.id],
        })
      }
    }

    // A successful EXPAND redraws the actual map: conquer contested rival
    // land, settle unowned land, or contest a rival holding — in that
    // escalation order (see territory.ts for why conquest takes two wins).
    if (outcome.success && ambitionGoal === 'EXPAND') {
      const [locations, rivalIds, adjacencyRows, homeLocation] = await Promise.all([
        prisma.location.findMany({
          // Nobody's borders reach another world.
          where: { campaignId, world: null },
          select: { id: true, name: true, ownerFactionId: true, isContested: true },
        }),
        findRivalIds(factionTies(faction)),
        prisma.locationAdjacency.findMany({
          where: { campaignId },
          select: { locationAId: true, locationBId: true, distance: true },
        }),
        // #108: the claimant's own "home base" for nearest-neighbor
        // selection — its first-owned territory by creation date. No
        // stored "faction capital" concept exists; this is the simplest
        // deterministic proxy for one.
        prisma.location.findFirst({
          where: { campaignId, ownerFactionId: faction.id },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        }),
      ])
      const adjacencyEdges: AdjacencyEdge[] = adjacencyRows

      const claim = decideTerritoryClaim(locations, faction.id, rivalIds, {
        edges: adjacencyEdges,
        homeLocationId: homeLocation?.id ?? null,
      })

      if (claim.kind === 'conquer' || claim.kind === 'settle') {
        await prisma.location.update({
          where: { id: claim.locationId },
          data: { ownerFactionId: faction.id, isContested: false },
        })
      } else if (claim.kind === 'contest') {
        await prisma.location.update({
          where: { id: claim.locationId },
          data: { isContested: true },
        })
      }

      if (claim.kind !== 'none') {
        const formerOwnerId = locations.find((l) => l.id === claim.locationId)?.ownerFactionId
        const reasonByKind = {
          conquer: `${faction.name} seizes ${claim.locationName}, taking it from its former masters`,
          settle: `${faction.name} claims ${claim.locationName}, bringing it under its banner`,
          contest: `${faction.name} moves against ${claim.locationName}, contesting its rival's hold on it`,
        } as const
        changes.push({
          entityType: 'FACTION',
          entityId: faction.id,
          entityName: faction.name,
          campaignId,
          field: claim.kind === 'contest' ? 'territoryContested' : 'territoryClaimed',
          previousValue: '(none)',
          newValue: claim.locationName,
          reason: reasonByKind[claim.kind],
          significant: true,
          importance: 'MAJOR',
          relatedIds: [claim.locationId, ...(formerOwnerId ? [formerOwnerId] : [])],
          causes: [
            contestOver(claim.locationId),
            { type: 'faction.ambitionResolved', target: [faction.id], within: 0 },
          ],
        })
        console.log(`  🗺️ ${reasonByKind[claim.kind]}`)
      }
    }

    // #104/#227: multi-stage ambitions — a successful ambition can spawn a
    // new clock continuing the same agenda instead of resolving cleanly,
    // gated on the faction's own drifted belief still supporting more of
    // the same (see decideAgendaContinuation). Uses ambitionGoal (the goal
    // THIS agenda is actually pursuing), not faction.goal — a same-tick
    // belief-drift override of faction.goal must not silently end an
    // agenda whose own goal never changed, nor continue it under a
    // different goal's mechanical shape/flavor than the one it started
    // with. Legacy clocks with no stored goal fall back to faction.goal,
    // same as ambitionGoal's own fallback above.
    if (ambitionGoal === 'ENRICH' || ambitionGoal === 'EXPAND' || ambitionGoal === 'DESTABILIZE_RIVAL') {
      const rootAgendaId = clock.agendaId ?? clock.id
      const priorStageCount = await prisma.clock.count({
        where: { OR: [{ id: rootAgendaId }, { agendaId: rootAgendaId }] },
      })
      const belief = parseBeliefVector(faction.beliefVector)
      const continues = decideAgendaContinuation({
        outcomeSuccess: outcome.success,
        goal: ambitionGoal,
        belief,
        priorStageCount,
      })

      if (continues) {
        const stageNumber = priorStageCount + 1
        const { name, flavor } = buildAgendaContinuationName(faction.name, faction.archetype, ambitionGoal, stageNumber)
        const shape = AMBITION_SHAPES[ambitionGoal]!

        await prisma.clock.create({
          data: {
            campaignId,
            name,
            description: shape.fallbackConsequence(faction.name),
            category: shape.category,
            maxTicks: shape.maxTicks,
            currentTicks: 0,
            consequence: shape.fallbackConsequence(faction.name),
            gmNotes: clock.targetFactionId
              ? `Ambition type: ${flavor} (continuing agenda, stage ${stageNumber}, targeting ${target?.name ?? 'its rival'})`
              : `Ambition type: ${flavor} (continuing agenda, stage ${stageNumber})`,
            sourceFactionId: faction.id,
            targetFactionId: clock.targetFactionId,
            agendaId: rootAgendaId,
            // #227: propagate the agenda's own goal forward, not
            // faction.goal — every stage of one continuing agenda stays
            // pinned to the goal it started with, immune to belief drift
            // changing the faction's current headline goal mid-chain.
            goal: ambitionGoal,
          },
        })

        changes.push({
          entityType: 'FACTION',
          entityId: faction.id,
          entityName: faction.name,
          campaignId,
          field: 'agendaContinued',
          previousValue: clock.name,
          newValue: name,
          reason: `${faction.name}'s success only whets its appetite — it presses on with ${name}`,
          significant: true,
          importance: 'NORMAL',
        })

        console.log(`  🔁 ${faction.name}'s agenda continues into stage ${stageNumber}: ${name}`)
      }
    }

    await prisma.timelineEvent.create({
      data: {
        campaignId,
        turnNumber: currentTurn,
        title: clockEventTitle(clock.name, outcome.success ? 'succeeded' : 'failed'),
        summaryPublic: outcome.consequenceText,
        summaryGM: `${outcome.consequenceText} (Δresources ${outcome.resourceDelta >= 0 ? '+' : ''}${outcome.resourceDelta}, Δstability ${outcome.stabilityDelta >= 0 ? '+' : ''}${outcome.stabilityDelta}, Δmilitary ${outcome.militaryDelta >= 0 ? '+' : ''}${outcome.militaryDelta})`,
        isOffscreen: true,
        visibility: clock.isHidden ? 'GM_ONLY' : 'PUBLIC',
        inGameDayNumber,
      },
    })

    console.log(`  🎯 ${faction.name}'s ambition ${outcome.success ? 'succeeded' : 'failed'}: ${outcome.consequenceText}`)
  }

  if (changes.length > 0) {
    await persistWorldEvents(campaignId, currentTurn, changes)
    await logSignificantChanges(campaignId, currentTurn, changes)
  }
}
