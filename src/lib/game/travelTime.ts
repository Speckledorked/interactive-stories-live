// Holds a scene's clock to the distance the characters in it covered.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { hoursOnTheRoad } from './journeys'
import { MAX_TIME_PASSAGE_HOURS_PER_SCENE } from './tick/pacing'

/** Where the characters in a scene are, to compare with once it has moved
 *  them. Never throws: losing track of the road must not cost a scene. */
export async function whereTheyStand(campaignId: string, characterIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, string>> {
  if (characterIds.length === 0) return new Map()
  try {
    const characters = await db.character.findMany({
      where: { campaignId, id: { in: characterIds }, isAlive: true, locationId: { not: null } }, select: { id: true, locationId: true },
    })
    return new Map(characters.map((c) => [c.id, c.locationId!]))
  } catch (error) {
    console.error('⚠️  Could not read where the characters are (non-critical):', error)
    return new Map()
  }
}

/** The least time that can have gone by since `stoodAt` was read. Never
 *  throws, for the same reason. */
export async function hoursTravelled(campaignId: string, stoodAt: Map<string, string>, hoursPerStep: number, db: Prisma.TransactionClient = prisma): Promise<number> {
  try {
    const now = await whereTheyStand(campaignId, [...stoodAt.keys()], db)
    const moves = [...now].flatMap(([id, to]) => {
      const from = stoodAt.get(id)
      return from && from !== to ? [{ from, to }] : []
    })
    if (moves.length === 0) return 0
    const [places, edges] = await Promise.all([
      db.location.findMany({ where: { campaignId }, select: { id: true, name: true, locationType: true } }),
      db.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    ])
    return Math.min(MAX_TIME_PASSAGE_HOURS_PER_SCENE, hoursOnTheRoad(moves, places, edges, hoursPerStep))
  } catch (error) {
    console.error('⚠️  Could not work out the travel time (non-critical):', error)
    return 0
  }
}
