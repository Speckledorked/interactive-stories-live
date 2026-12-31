// Where places sit on the world map. Pure.
//
// The world is a graph of roads with lengths and nothing else, so the map is
// drawn from it: places a short road apart end up close together. A place
// that has been put somewhere never moves again. New ones are fitted in
// around it, so the map a player has learned stays the map.

import type { AdjacencyEdge } from '../worldGraph'
import { stableHash } from '../tick/types'

/** Map units to one unit of road. */
export const ROAD_UNIT = 100
/** No two places are drawn closer than this. */
const ELBOW_ROOM = 70
const ROUNDS = 160

export interface Spot { x: number; y: number }

/** A number from 0 to 1 that is always the same for the same key. */
export const steady = (key: string) => (stableHash(`${stableHash(key)}:${key}`) % 1000) / 1000

/** Road lengths from one place to all others. */
function roadsFrom(start: string, next: Map<string, Array<[string, number]>>): Map<string, number> {
  const far = new Map([[start, 0]])
  const open = [start]
  while (open.length > 0) {
    let i = 0
    for (let j = 1; j < open.length; j++) if (far.get(open[j])! < far.get(open[i])!) i = j
    const [at] = open.splice(i, 1)
    for (const [to, length] of next.get(at) ?? []) {
      const total = far.get(at)! + length
      const known = far.get(to)
      if (known !== undefined && known <= total) continue
      if (known === undefined) open.push(to)
      far.set(to, total)
    }
  }
  return far
}

/** Spots for every id not already in `placed`. */
export function placeOnMap(ids: string[], edges: AdjacencyEdge[], placed: Map<string, Spot>): Map<string, Spot> {
  const all = [...new Set([...placed.keys(), ...ids])].sort()
  const free = all.filter((id) => !placed.has(id))
  if (free.length === 0) return new Map()

  const next = new Map<string, Array<[string, number]>>()
  for (const { locationAId: a, locationBId: b, distance } of edges) {
    // Roads are never quite the same length, or every map would be a circle.
    const length = Math.max(1, distance) * (0.75 + 0.5 * steady(`${a}|${b}`))
    next.set(a, [...(next.get(a) ?? []), [b, length]])
    next.set(b, [...(next.get(b) ?? []), [a, length]])
  }

  const spots = new Map(placed)
  free.forEach((id, i) => {
    const near = (next.get(id) ?? []).map(([n]) => placed.get(n)).filter((s): s is Spot => !!s)
    const angle = near.length > 0 ? steady(id) * Math.PI * 2 : (i / free.length) * Math.PI * 2
    const out = near.length > 0 ? ROAD_UNIT : (free.length * ROAD_UNIT) / 6 + ROAD_UNIT / 2
    const mid = near.length > 0
      ? { x: near.reduce((t, s) => t + s.x, 0) / near.length, y: near.reduce((t, s) => t + s.y, 0) / near.length }
      : { x: 0, y: 0 }
    spots.set(id, { x: mid.x + Math.cos(angle) * out, y: mid.y + Math.sin(angle) * out })
  })

  // Move each free place to where its distances to all the others agree best.
  const roads = new Map(free.map((id) => [id, roadsFrom(id, next)]))
  for (let round = 0; round < ROUNDS; round++) {
    for (const id of free) {
      const at = spots.get(id)!
      let x = 0, y = 0, weight = 0
      for (const other of all) {
        if (other === id) continue
        const to = spots.get(other)!
        const want = (roads.get(id)!.get(other) ?? 4) * ROAD_UNIT
        const is = Math.hypot(at.x - to.x, at.y - to.y) || 1
        const w = 1 / (want * want)
        x += w * (to.x + ((at.x - to.x) / is) * want)
        y += w * (to.y + ((at.y - to.y) / is) * want)
        weight += w
      }
      if (weight > 0) spots.set(id, { x: x / weight, y: y / weight })
    }
  }

  // Then give anybody still crowded some room.
  for (let round = 0; round < ROUNDS; round++) {
    let moved = false
    for (const id of free) {
      for (const other of all) {
        if (other === id) continue
        const at = spots.get(id)!
        const to = spots.get(other)!
        const is = Math.hypot(at.x - to.x, at.y - to.y)
        if (is >= ELBOW_ROOM) continue
        const angle = is > 0.01 ? Math.atan2(at.y - to.y, at.x - to.x) : steady(id) * Math.PI * 2
        const push = ELBOW_ROOM - is + 1
        spots.set(id, { x: at.x + Math.cos(angle) * push, y: at.y + Math.sin(angle) * push })
        moved = true
      }
    }
    if (!moved) break
  }

  return new Map(free.map((id) => {
    const { x, y } = spots.get(id)!
    return [id, { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }]
  }))
}
