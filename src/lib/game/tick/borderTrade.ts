// What border laws do to the roads.
//
// A faction's own purse feels its border laws in tick/politicsTick.ts. This is
// everybody else: neighbors who lived off the trade that crossed, and goods
// that had to pass through somebody's land to get home.

import type { FactionLawKind } from '@prisma/client'
import { clamp } from './types'
import { shortestPath, type AdjacencyEdge } from '../worldGraph'

export type Borders = 'OPEN' | 'CLOSED'
export interface BorderLaw { id: string; borders: Borders; turnEnacted: number }

/** How far apart two factions' nearest ground can lie, through land nobody
 *  holds, and still trade. */
const NEIGHBORLY = 3
/** The most that neighbors' border laws are worth to anybody in a turn. */
const MOST_TRADE = 2

export const bordersOf = (laws: Array<{ kind: FactionLawKind }>): Borders | null =>
  laws.some((l) => l.kind === 'CLOSED_BORDERS') ? 'CLOSED' : laws.some((l) => l.kind === 'OPEN_BORDERS') ? 'OPEN' : null

const pair = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`)

/** Pure. Who has whom for a neighbor, by road. Third parties' land is a wall. */
export function neighborsByRoad(ownerOf: ReadonlyMap<string, string | null>, edges: AdjacencyEdge[]): Map<string, Set<string>> {
  const roads = new Map<string, string[]>()
  const join = (from: string, to: string) => roads.set(from, [...(roads.get(from) ?? []), to])
  for (const e of edges) {
    join(e.locationAId, e.locationBId)
    join(e.locationBId, e.locationAId)
  }
  const found = new Map<string, Set<string>>()
  for (const owner of new Set([...ownerOf.values()].filter((o): o is string => !!o))) {
    const theirs = new Set<string>()
    const seen = new Set([...ownerOf].filter(([, o]) => o === owner).map(([id]) => id))
    let edge = [...seen]
    for (let step = 0; step < NEIGHBORLY && edge.length > 0; step++) {
      const next: string[] = []
      for (const to of edge.flatMap((id) => roads.get(id) ?? [])) {
        if (seen.has(to)) continue
        seen.add(to)
        const holder = ownerOf.get(to)
        if (holder) theirs.add(holder)
        else next.push(to)
      }
      edge = next
    }
    if (theirs.size > 0) found.set(owner, theirs)
  }
  return found
}

/** Pure. What its neighbors' border laws are worth to each faction this turn. */
export function tradeFromNeighbors(neighbors: ReadonlyMap<string, ReadonlySet<string>>, borders: ReadonlyMap<string, Borders>, atWar: ReadonlySet<string>): Map<string, number> {
  const worth = new Map<string, number>()
  for (const [id, theirs] of neighbors) {
    // Shutting your own borders stops the trade whatever the neighbors do.
    if (borders.get(id) === 'CLOSED') continue
    const sum = [...theirs].reduce((total, n) => {
      const law = atWar.has(pair(id, n)) ? undefined : borders.get(n)
      return total + (law === 'OPEN' ? 1 : law === 'CLOSED' ? -1 : 0)
    }, 0)
    if (sum !== 0) worth.set(id, clamp(sum, -MOST_TRADE, MOST_TRADE))
  }
  return worth
}

/** Pure. Everybody on opposite sides of a war, for tradeFromNeighbors. */
export function enemies(wars: Array<{ participants: Array<{ factionId: string; side: string }> }>): Set<string> {
  return new Set(wars.flatMap((w) => w.participants.flatMap((a) => w.participants.filter((b) => b.side !== a.side).map((b) => pair(a.factionId, b.factionId)))))
}

/** Pure. Whose closed border stands between two of a faction's own places,
 *  when there is no way round. Null when goods can get through. */
export function heldAtBorder(route: { fromLocationId: string; toLocationId: string }, owner: string, ownerOf: ReadonlyMap<string, string | null>, borders: ReadonlyMap<string, Borders>, edges: AdjacencyEdge[]): string | null {
  const shutBy = (id: string) => {
    const holder = ownerOf.get(id)
    return holder && holder !== owner && borders.get(holder) === 'CLOSED' ? holder : null
  }
  const straight = shortestPath(edges, route.fromLocationId, route.toLocationId)
  const wall = straight?.path.map(shutBy).find((h) => h !== null)
  if (!wall) return null
  const around = edges.filter((e) => !shutBy(e.locationAId) && !shutBy(e.locationBId))
  return shortestPath(around, route.fromLocationId, route.toLocationId) ? null : wall
}
