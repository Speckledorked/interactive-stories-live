// The dead have friends. Everyone living on record as an ALLY of somebody a
// player character had a hand in killing holds it against that character.

import type { Prisma } from '@prisma/client'
import { feel, regardMap } from './regard'

/** What killing somebody costs with each person who counted them a friend,
 *  on the -100..100 rapport meters. */
export const GRUDGE_TRUST_DELTA = -40
export const GRUDGE_TENSION_DELTA = 40

/** Everybody living who counted this person a friend. */
export async function friendsOf(db: Prisma.TransactionClient, campaignId: string, npcId: string) {
  const friend = { select: { id: true, name: true, isAlive: true, disposition: true } }
  const ties = await db.npcTie.findMany({
    where: { campaignId, type: 'ALLY', OR: [{ npcAId: npcId }, { npcBId: npcId }] },
    select: { npcA: friend, npcB: friend },
  })
  return ties.map((t) => (t.npcA.id === npcId ? t.npcB : t.npcA)).filter((n) => n.isAlive)
}

/**
 * `killer.relationships` is updated in memory as well as in the database:
 * a caller may go on to work from this same object and write the whole map
 * back. `share` is how much of the blame is theirs.
 */
export async function applyGrudges(
  db: Prisma.TransactionClient,
  campaignId: string,
  dead: { id: string; name: string },
  killer: { id: string; name: string; relationships: Prisma.JsonValue },
  why = `Killed their friend ${dead.name}`,
  share = 1
): Promise<void> {
  const mourners = await friendsOf(db, campaignId, dead.id)
  if (mourners.length === 0) return

  const relationships = { ...regardMap(killer.relationships) }
  for (const mourner of mourners) {
    relationships[mourner.id] = feel(
      relationships[mourner.id], { trust: GRUDGE_TRUST_DELTA * share, tension: GRUDGE_TENSION_DELTA * share }, why
    )
    console.log(`  🖤 ${mourner.name} will not forgive ${killer.name} for ${dead.name}`)
  }
  const data = { relationships: relationships as unknown as Prisma.InputJsonObject }
  await db.character.update({ where: { id: killer.id }, data })
  killer.relationships = data.relationships as Prisma.JsonObject
}
