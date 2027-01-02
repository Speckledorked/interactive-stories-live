// src/lib/game/reach.ts
//
// What a scene can change for a player's character who is not in it (#639).
// It cannot hurt, pay, equip or move them, or teach them anything. What other
// people make of them, and what is owed, can change behind their back.

import type { Prisma } from '@prisma/client'
import type { PCChanges } from '@/lib/contract/schema'
import { prisma } from '@/lib/prisma'
import { resolveEntityByNameOrId } from './entityResolution'
import { busyElsewhere } from './sceneOpening'

type Change = keyof PCChanges['changes']

/** The whole list. Everything else needs them to be there. */
export const REACHES_THE_ABSENT: readonly Change[] = [
  'standing_changes',
  'debt_changes',
  'promise_changes',
  'relationship_changes',
  'consequences_add',
  'consequences_remove',
  'advancement_tier',
]

interface Somebody { id: string; name: string; here: boolean }

/** Every character in the campaign, and whether they are in this scene. The
 *  dead count as where they fell, so that what they carried can be taken. */
export async function whoIsHere(campaignId: string, scene: { id: string; participants: Prisma.JsonValue }): Promise<Somebody[]> {
  const { scoped, characterIds = [] } = (scene.participants ?? {}) as { scoped?: boolean; characterIds?: string[] }
  const everybody = await prisma.character.findMany({
    where: { campaignId },
    select: { id: true, name: true, isAlive: true, user: { select: { campaignMemberships: { where: { campaignId }, select: { id: true } } } } },
    orderBy: { id: 'asc' },
  })
  const busy = scoped ? null : await busyElsewhere(campaignId, scene.id)
  return everybody.map(({ id, name, isAlive, user }) => ({
    id, name,
    here: (busy ? !busy.has(id) : characterIds.includes(id)) && (!isAlive || user.campaignMemberships.length > 0),
  }))
}

/** Takes out of `updates` what cannot reach somebody who is not here. Returns
 *  what it turned away, in words a player can read. */
export function leaveTheAbsentAlone(updates: { pc_changes?: Array<{ character_name_or_id: string; changes: object }> }, everybody: Somebody[]): string[] {
  const turnedAway = new Set<string>()
  for (const entry of updates.pc_changes ?? []) {
    const found = resolveEntityByNameOrId(everybody, entry.character_name_or_id)
    if (found.kind !== 'found' || found.entity.here) continue
    const told = Object.entries(entry.changes ?? {})
    const reaches = told.filter(([what]) => (REACHES_THE_ABSENT as readonly string[]).includes(what))
    if (reaches.length < told.length) turnedAway.add(found.entity.name)
    entry.changes = Object.fromEntries(reaches)
  }
  return [...turnedAway].map((name) => `${name} was not there, so nothing told of them here touched them.`)
}
