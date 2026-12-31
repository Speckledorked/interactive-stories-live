// A promise nobody dealt with becomes a promise broken.
//
// The deadline is on the world clock, which runs while nobody plays. So a
// passed deadline first marks the pledge overdue, and the storyteller is
// told. Only when the table has since played OVERDUE_GRACE_SCENES more
// scenes without settling it does it break here.

import type { Prisma } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange } from './types'
import { OVERDUE_GRACE_SCENES, settlePledge } from '../pledges'
import { regardMap, type RegardMap } from '../regard'

export async function tickPledges(ctx: TickContext): Promise<TickHandlerResult> {
  const meta = await ctx.db.worldMeta.findUnique({
    where: { campaignId: ctx.campaignId },
    select: { currentTurnNumber: true, totalElapsedGameHours: true },
  })
  if (!meta) return { changes: [] }

  const late = await ctx.db.pledge.findMany({
    where: {
      campaignId: ctx.campaignId,
      status: 'OPEN',
      dueAtHours: { lte: meta.totalElapsedGameHours },
      character: { isAlive: true },
    },
    include: {
      character: { select: { id: true, name: true, relationships: true, locationId: true } },
      toNpc: { select: { isAlive: true } },
      toFaction: { select: { isActive: true } },
    },
    orderBy: { id: 'asc' },
  })

  const changes: WorldChange[] = []
  const feelings = new Map<string, RegardMap>()
  for (const pledge of late) {
    if (pledge.overdueSince === null) {
      if (!ctx.dryRun) {
        await ctx.db.pledge.update({ where: { id: pledge.id }, data: { overdueSince: meta.currentTurnNumber } })
      }
      continue
    }
    if (meta.currentTurnNumber < pledge.overdueSince + OVERDUE_GRACE_SCENES) continue

    const { character } = pledge
    const relationships = feelings.get(character.id) ?? { ...regardMap(character.relationships) }
    // The dead do not hold anybody to anything.
    const nobodyLeft = pledge.toNpc?.isAlive === false || pledge.toFaction?.isActive === false
    changes.push(...(await settlePledge(
      ctx.db,
      { campaignId: ctx.campaignId, characterId: character.id, characterName: character.name, locationId: character.locationId, relationships },
      pledge,
      nobodyLeft ? 'RELEASED' : 'BROKEN',
      nobodyLeft ? 'There is nobody left to hold them to it.' : 'The time came and went.',
      meta.currentTurnNumber,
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
