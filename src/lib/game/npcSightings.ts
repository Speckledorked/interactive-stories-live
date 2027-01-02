// What each character last saw or heard of where an NPC is.
//
// Standing somewhere records who is there. Word of a move updates the
// account, including a garbled one. The map reads these for places the
// character is not looking at now.

import type { Prisma, PrismaClient } from '@prisma/client'
import { roadsFrom, type Ground } from './journeys'
import type { AdjacencyEdge } from './worldGraph'

type Db = PrismaClient | Prisma.TransactionClient

export async function rememberNpcSightings(
  db: Db,
  campaignId: string,
  turn: number,
  characters: Array<{ id: string; locationId: string | null }>,
  places: Array<Ground & { name: string; isDiscovered: boolean }>,
  edges: AdjacencyEdge[],
): Promise<void> {
  const npcs = await db.nPC.findMany({
    where: { campaignId, isAlive: true, isDiscovered: true, locationId: { not: null } },
    select: { id: true, locationId: true },
  })
  const byPlace = new Map<string, string[]>()
  for (const npc of npcs) {
    if (!npc.locationId) continue
    byPlace.set(npc.locationId, [...(byPlace.get(npc.locationId) ?? []), npc.id])
  }
  const placeByName = new Map(places.filter((p) => p.isDiscovered).map((p) => [p.name.toLowerCase(), p.id]))
  const knownNpc = new Set(npcs.map((n) => n.id))

  const writes: Prisma.PrismaPromise<unknown>[] = []
  for (const character of characters) {
    if (!character.locationId) continue
    const here = new Set<string>([character.locationId])
    const town = roadsFrom(character.locationId, places, edges)?.at.id
    if (town) here.add(town)
    const present = [...here].flatMap((id) => byPlace.get(id) ?? [])
    writes.push(db.npcSighting.deleteMany({
      where: present.length > 0
        ? { characterId: character.id, locationId: { in: [...here] }, npcId: { notIn: present } }
        : { characterId: character.id, locationId: { in: [...here] } },
    }))
    for (const placeId of here) {
      for (const npcId of byPlace.get(placeId) ?? []) {
        writes.push(db.npcSighting.upsert({
          where: { characterId_npcId: { characterId: character.id, npcId } },
          create: { campaignId, characterId: character.id, npcId, locationId: placeId, turnNumber: turn, how: 'SEEN', distorted: false },
          update: { locationId: placeId, turnNumber: turn, how: 'SEEN', distorted: false },
        }))
      }
    }
  }

  for (const write of writes) await write
  writes.length = 0

  const heardRows = await db.eventWitness.findMany({
    where: {
      campaignId, characterId: { in: characters.map((c) => c.id) },
      worldEvent: { type: 'npc.currentLocation', targetId: { in: [...knownNpc] } },
    },
    select: {
      characterId: true, distorted: true, turnNumber: true,
      worldEvent: { select: { targetId: true, newValue: true, turnNumber: true } },
    },
  })
  const heard = heardRows.filter((n) => n.characterId && n.worldEvent.newValue)
  const existing = heard.length === 0 ? [] : await db.npcSighting.findMany({
    where: { characterId: { in: [...new Set(heard.map((h) => h.characterId!))] }, npcId: { in: [...new Set(heard.map((h) => h.worldEvent.targetId))] } },
    select: { characterId: true, npcId: true, turnNumber: true, how: true },
  })
  const held = new Map(existing.map((s) => [`${s.characterId}:${s.npcId}`, s]))
  for (const item of heard) {
    const placeId = placeByName.get(item.worldEvent.newValue!.toLowerCase())
    if (!placeId) continue
    const characterId = item.characterId!
    const was = held.get(`${characterId}:${item.worldEvent.targetId}`)
    // A later look beats an older rumor. A rumor does not overwrite a look
    // from the same turn or later.
    if (was && (was.turnNumber > item.turnNumber || (was.how === 'SEEN' && was.turnNumber >= item.turnNumber))) continue
    writes.push(db.npcSighting.upsert({
      where: { characterId_npcId: { characterId, npcId: item.worldEvent.targetId } },
      create: {
        campaignId, characterId, npcId: item.worldEvent.targetId, locationId: placeId,
        turnNumber: item.turnNumber, how: 'HEARD', distorted: item.distorted,
      },
      update: { locationId: placeId, turnNumber: item.turnNumber, how: 'HEARD', distorted: item.distorted },
    }))
    held.set(`${characterId}:${item.worldEvent.targetId}`, { characterId, npcId: item.worldEvent.targetId, turnNumber: item.turnNumber, how: 'HEARD' })
  }
  for (const write of writes) await write
}

export function whenKnown(turn: number, now: number): string {
  const ago = now - turn
  if (ago <= 0) return 'just now'
  if (ago <= 2) return 'recently'
  return 'a while ago'
}
