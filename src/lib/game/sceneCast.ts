// src/lib/game/sceneCast.ts
//
// Who is in a scene, and who it waits for. Somebody who is down cannot act, so
// a scene goes on without them while anybody else can. When nobody can, it
// waits for all of them: what they send is a thought, the story tells what
// becomes of them, and whoever is not dying comes round (#651).
//
// party.ts answers the same for the story page from what it already has.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { backOnTheirFeet, isCriticallyDying, parseHarmState } from './harm'
import { isAble } from './party'
import { played } from './present'
import { busyElsewhere } from './sceneOpening'

interface CastMember { id: string; name: string; userId: string; harm: number; conditions: unknown }

/** Living characters in a scene. An open one has everybody who is not in another. */
export async function sceneCast(campaignId: string, scene: { id: string; participants?: unknown }): Promise<CastMember[]> {
  const { scoped, characterIds = [] } = (scene.participants ?? {}) as { scoped?: boolean; characterIds?: string[] }
  const cast = await prisma.character.findMany({
    where: { campaignId, isAlive: true, ...played(campaignId), ...(scoped ? { id: { in: characterIds } } : {}) },
    select: { id: true, name: true, userId: true, harm: true, conditions: true },
    orderBy: { id: 'asc' },
  })
  if (scoped) return cast
  const busy = await busyElsewhere(campaignId, scene.id)
  return cast.filter((c) => !busy.has(c.id))
}

/** With nobody able to act, whoever can come round this turn. Pure. */
export function comingRound(cast: CastMember[]): { id: string; name: string }[] {
  if (cast.some(isAble)) return []
  return cast
    .filter((c) => !isCriticallyDying(c) && backOnTheirFeetNow(c))
    .map(({ id, name }) => ({ id, name }))
}

/** What they are like once they come round, if being down is all that holds them. */
function backOnTheirFeetNow(c: { harm: number; conditions: unknown }) {
  const state = parseHarmState(c.conditions)
  const harm = Math.min(c.harm, 5)
  const conditions = backOnTheirFeet(harm, state.conditions)
  return isAble({ harm, conditions: { ...state, conditions } }) ? { harm, conditions: { ...state, conditions } } : null
}

/** Saved with the turn that told of it. */
export async function comeRound(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const down = await tx.character.findMany({ where: { id: { in: ids }, isAlive: true }, select: { id: true, harm: true, conditions: true } })
  for (const c of down) {
    const up = isCriticallyDying(c) ? null : backOnTheirFeetNow(c)
    if (up) await tx.character.update({ where: { id: c.id }, data: { harm: up.harm, conditions: up.conditions as unknown as Prisma.InputJsonObject } })
  }
}
