// Laying out a world that is not the one the story is set in. Each has a map
// to itself: nothing on one is near anything on another, and no road joins them.

import type { Prisma } from '@prisma/client'
import { arrange, roadsBetween } from './geography'
import type { Spot } from './layout'

type Tx = Prisma.TransactionClient

/** Our map's spots as the 0 to 100 a sketch is made in. */
export function asSketch(spots: Map<string, Spot>): Map<string, Spot> {
  const all = [...spots.values()]
  if (all.length === 0) return new Map()
  const x = Math.min(...all.map((s) => s.x)), y = Math.min(...all.map((s) => s.y))
  const size = Math.max(...all.map((s) => s.x - x), ...all.map((s) => s.y - y), 1)
  return new Map([...spots].map(([id, s]) => [id, { x: Math.round(10 + ((s.x - x) / size) * 80), y: Math.round(10 + ((s.y - y) / size) * 80) }]))
}

/** Put whatever on this world has no spot yet onto its map, with roads to it.
 *  `sketch` is where those lie, 0 to 100 like `asSketch`. */
export async function layOut(tx: Tx, campaignId: string, world: string, sketch: Map<string, Spot>): Promise<void> {
  const places = await tx.location.findMany({ where: { campaignId, world }, select: { id: true, mapX: true, mapY: true, region: true, terrain: true }, orderBy: { id: 'asc' } })
  const fixed = new Map(places.flatMap((p) => (p.mapX !== null && p.mapY !== null ? [[p.id, { x: p.mapX, y: p.mapY }] as const] : [])))
  const fresh = places.filter((p) => !fixed.has(p.id))
  if (fresh.length === 0) return
  const { spots } = arrange({
    ids: places.map((p) => p.id), fixed, charted: new Map(), bearings: [],
    sketch: new Map([...sketch, ...asSketch(fixed)]), regionOf: new Map(places.map((p) => [p.id, p.region])),
  })
  for (const { id } of fresh) await tx.location.update({ where: { id }, data: { mapX: spots.get(id)!.x, mapY: spots.get(id)!.y } })
  const roads = roadsBetween(places.map((p) => ({ id: p.id, ...spots.get(p.id)!, terrain: p.terrain }))).filter((r) => !fixed.has(r.locationAId) || !fixed.has(r.locationBId))
  if (roads.length > 0) await tx.locationAdjacency.createMany({ data: roads.map((r) => ({ campaignId, ...r })), skipDuplicates: true })
}
