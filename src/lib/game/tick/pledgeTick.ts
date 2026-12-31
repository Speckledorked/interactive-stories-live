// What happens to a promise nobody is dealing with.
//
// Past its deadline: the deadline is on the world clock, which runs while
// nobody plays. So a passed deadline first marks the pledge overdue, and the
// storyteller is told. Only when the table has since played
// OVERDUE_GRACE_SCENES more scenes without settling it does it break here.
//
// Somebody dies: a pledge that needed them alive fails, and one made to them
// lapses, but not before the character has heard (EventWitness). Whoever it
// was made to reacts when they hear in turn. Other news is weighed against a
// promise in ../pledgeReview.ts, after the tick.

import type { Prisma } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange } from './types'
import { EVENT_TEXT, OVERDUE_GRACE_SCENES, pledgeHolder, reactToPledge, settlePledge } from '../pledges'
import { whenDue } from '../npcPledges'
import { regardMap, type RegardMap } from '../regard'
import type { CauseRef } from './causes'

const SWORN = 3

export async function tickPledges(ctx: TickContext): Promise<TickHandlerResult> {
  const meta = await ctx.db.worldMeta.findUnique({
    where: { campaignId: ctx.campaignId },
    select: { currentTurnNumber: true, totalElapsedGameHours: true },
  })
  if (!meta) return { changes: [] }

  const pledges = await ctx.db.pledge.findMany({
    where: {
      campaignId: ctx.campaignId,
      character: { isAlive: true },
      OR: [
        { status: 'OPEN', dueAtHours: { lte: meta.totalElapsedGameHours } },
        { status: 'OPEN', needsNpc: { isAlive: false } },
        { status: 'OPEN', toNpc: { isAlive: false } },
        { status: 'FAILED', toUnaware: true },
      ],
    },
    include: {
      character: { select: { id: true, name: true, relationships: true, locationId: true } },
      toNpc: { select: { id: true, name: true, isAlive: true } },
      toFaction: { select: { isActive: true } },
      needsNpc: { select: { id: true, name: true, isAlive: true } },
    },
    orderBy: { id: 'asc' },
  })
  const promisers = await ctx.db.npcPledge.findMany({ where: { campaignId: ctx.campaignId, status: 'OPEN', npc: { isAlive: false } }, select: { npcId: true } })
  const heardOf = await whoHeardOfDeaths(ctx, [
    ...pledges.flatMap((p) => [p.needsNpc, p.toNpc]).flatMap((n) => (n && !n.isAlive ? [n.id] : [])), ...promisers.map((p) => p.npcId),
  ])

  // What others have promised a character comes due too.
  const changes: WorldChange[] = await whenDue(ctx, meta.currentTurnNumber, meta.totalElapsedGameHours, heardOf)
  const feelings = new Map<string, RegardMap>()
  for (const pledge of pledges) {
    const { character, needsNpc, toNpc } = pledge
    const relationships = feelings.get(character.id) ?? { ...regardMap(character.relationships) }
    const who = { campaignId: ctx.campaignId, characterId: character.id, characterName: character.name, locationId: character.locationId, relationships }
    const turn = meta.currentTurnNumber

    if (pledge.status === 'FAILED') {
      const holder = await pledgeHolder(ctx.db, pledge)
      if (holder && pledge.endedByEventId) {
        const heard = await ctx.db.eventWitness.findFirst({
          where: { worldEventId: pledge.endedByEventId, npcId: holder.id }, select: { id: true },
        })
        if (!heard) continue
      } else if (holder && pledge.needsNpcId && !heardOf(pledge.needsNpcId, holder.id)) continue
      if (!ctx.dryRun) await ctx.db.pledge.update({ where: { id: pledge.id }, data: { toUnaware: false } })
      await reactToPledge(ctx.db, who, pledge, 'FAILED', pledge.atFault, ctx.dryRun)
      feelings.set(character.id, relationships)
      continue
    }

    if (needsNpc && !needsNpc.isAlive) {
      // Overdue is only ever marked while they lived, so it was late before
      // it was impossible.
      const death = heardOf(needsNpc.id, character.id)
      if (!death) continue
      const settled = await settlePledge(ctx.db, who, pledge, 'FAILED', `${needsNpc.name} is dead.`, turn, ctx.dryRun, {
        atFault: pledge.overdueSince !== null || death.by.includes(character.id),
        toUnaware: true,
        endedByEventId: death.eventId,
      })
      const causes: CauseRef[] = [
        { type: 'character.promiseMade', target: [character.id], newValue: [pledge.description.slice(0, EVENT_TEXT)] },
        { type: 'npc.isAlive', target: [needsNpc.id], newValue: ['deceased'] },
      ]
      changes.push(...settled.map((change) => ({ ...change, causes })))
      feelings.set(character.id, relationships)
      continue
    }

    // An oath outlives whoever it was sworn to. Anything less does not.
    if (toNpc && !toNpc.isAlive && pledge.weight < SWORN && heardOf(toNpc.id, character.id)) {
      await settlePledge(ctx.db, who, pledge, 'RELEASED', `${toNpc.name} is dead.`, turn, ctx.dryRun)
      continue
    }

    if (pledge.dueAtHours === null || pledge.dueAtHours > meta.totalElapsedGameHours) continue
    if (pledge.overdueSince === null) {
      if (!ctx.dryRun) await ctx.db.pledge.update({ where: { id: pledge.id }, data: { overdueSince: turn } })
      continue
    }
    if (turn < pledge.overdueSince + OVERDUE_GRACE_SCENES) continue

    // The dead do not hold anybody to anything.
    const nobodyLeft = toNpc?.isAlive === false || pledge.toFaction?.isActive === false
    changes.push(...(await settlePledge(
      ctx.db, who, pledge,
      nobodyLeft ? 'RELEASED' : 'BROKEN',
      nobodyLeft ? 'There is nobody left to hold them to it.' : 'The time came and went.',
      turn,
      ctx.dryRun
    )))
    feelings.set(character.id, relationships)
  }

  if (!ctx.dryRun) {
    for (const [id, relationships] of feelings) {
      await ctx.db.character.update({ where: { id }, data: { relationships: relationships as unknown as Prisma.InputJsonObject } })
    }
  }
  return { changes }
}

/**
 * Whether somebody has heard that one of these people died, and who was
 * behind it. A death from before such things were recorded is old news to
 * everybody.
 */
export async function whoHeardOfDeaths(ctx: TickContext, deadIds: string[]) {
  const deaths = deadIds.length === 0 ? [] : await ctx.db.worldEvent.findMany({
    where: { campaignId: ctx.campaignId, type: 'npc.isAlive', newValue: 'deceased', targetId: { in: deadIds } },
    select: { id: true, targetId: true, relatedIds: true, witnesses: { select: { characterId: true, npcId: true } } },
    orderBy: { turnNumber: 'asc' },
  })
  // Later rows win: somebody can come back, and die again.
  const latest = new Map(deaths.map((d) => [d.targetId, d]))
  return (deadId: string, listenerId: string): { by: string[]; eventId?: string } | null => {
    const death = latest.get(deadId)
    if (!death) return { by: [] }
    return death.witnesses.some((w) => w.characterId === listenerId || w.npcId === listenerId) ? { by: death.relatedIds, eventId: death.id } : null
  }
}
