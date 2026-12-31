// A call to arms reaches players' characters too.
//
// Anybody able who is standing on that ground when the recruiters come is on
// the rolls, stranger or not. What they owe is a debt like any other: it hangs
// over every dealing with that faction until they serve, get out of it, or the
// law ends.

import type { WorldMeta } from '@prisma/client'
import type { TickContext } from './types'
import { lawBinds } from '../laws'
import { MAX_HARM } from '../harm'

export const SERVICE = 'service under arms, owed under the call to arms'
type Meta = Pick<WorldMeta, 'currentTurnNumber'> | null

export async function callUp(ctx: TickContext, meta: Meta): Promise<void> {
  if (ctx.dryRun) return
  const { db, campaignId, turnNumber } = ctx
  await db.debt.updateMany({
    where: { campaignId, status: 'OUTSTANDING', law: { turnRepealed: { not: null } } },
    data: { status: 'RESOLVED', resolution: 'The call to arms ended', turnResolved: meta?.currentTurnNumber ?? 0, resolvedAt: new Date() },
  })
  const calls = await db.factionLaw.findMany({
    where: { kind: 'CALL_TO_ARMS', turnRepealed: null, faction: { campaignId, isActive: true } },
    select: { id: true, faction: { select: { id: true, name: true, leaderCharacterId: true } } },
    orderBy: { id: 'asc' },
  })
  for (const { id: lawId, faction } of calls) {
    const there = await db.character.findMany({
      where: {
        campaignId, isAlive: true, harm: { lt: MAX_HARM }, location: { ownerFactionId: faction.id },
        // Whoever rules anywhere answers to nobody's recruiters.
        ledFactions: { none: { isActive: true } }, debts: { none: { lawId } },
      },
      select: { id: true, factionStandings: { where: { factionId: faction.id }, select: { value: true } } },
      orderBy: { id: 'asc' },
    })
    const called = there.filter((c) => lawBinds(c.id, faction.leaderCharacterId, c.factionStandings[0]?.value ?? 0))
    for (const { id: characterId } of called) {
      await db.debt.upsert({
        where: { characterId_lawId: { characterId, lawId } },
        create: {
          campaignId, characterId, direction: 'OWED_BY_CHARACTER', counterpartyType: 'faction',
          counterpartyId: faction.id, counterpartyName: faction.name, lawId, description: SERVICE,
          turnCreated: meta?.currentTurnNumber ?? 0,
        },
        update: {},
      })
    }
  }
}
