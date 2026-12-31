// Where armies are, and what being there is worth. Pure.
//
// An army exists while its faction is at war (tick/armyTick.ts moves it).
// Every other time a faction's soldiers are at home, which is `seatOf`.

import { shortestPath, type AdjacencyEdge } from './worldGraph'

/** What a faction's soldiers count for in a war their army has not reached.
 *  Raiders and garrisons fight on, so it is not nothing. */
export const AWAY_SHARE = 0.5
/** The road between two places the map does not connect. */
const TRACKLESS = 3

export interface Held { id: string; ownerFactionId: string | null; population: number | null }

/** Where a faction musters: its leader's own ground, or failing that the
 *  biggest place it holds, or wherever its leader is. */
export function seatOf(factionId: string, places: Held[], leaderAt: string | null): string | null {
  const held = places.filter((p) => p.ownerFactionId === factionId)
  if (held.some((p) => p.id === leaderAt)) return leaderAt
  return [...held].sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || a.id.localeCompare(b.id))[0]?.id ?? leaderAt
}

export interface Position { locationId: string; nextLocationId: string | null; roadLeft: number; roadLength: number }

/**
 * One turn of marching. An army already on a road finishes it before it
 * turns round. Severe weather at either end of the road holds it where it is.
 */
export function march(at: Position, to: string, edges: AdjacencyEdge[], stormy: Set<string>): Position {
  let { nextLocationId: next, roadLeft, roadLength } = at
  if (!next) {
    if (at.locationId === to) return at
    const path = shortestPath(edges, at.locationId, to)?.path
    next = path?.[1] ?? to
    roadLength = path
      ? Math.min(...edges
          .filter((e) => (e.locationAId === at.locationId && e.locationBId === next) || (e.locationBId === at.locationId && e.locationAId === next))
          .map((e) => Math.max(1, e.distance)))
      : TRACKLESS
    roadLeft = roadLength
  }
  if (!stormy.has(at.locationId) && !stormy.has(next)) roadLeft--
  return roadLeft <= 0
    ? { locationId: next, nextLocationId: null, roadLeft: 0, roadLength: 0 }
    : { locationId: at.locationId, nextLocationId: next, roadLeft, roadLength }
}

/** What a faction brings to its war. No army on record means nobody has
 *  marched yet, and the war is fought as it stands. */
export function fieldStrength(faction: { military: number; army?: { turnArrived: number | null } | null }): number {
  return faction.army && faction.army.turnArrived === null ? faction.military * AWAY_SHARE : faction.military
}
