// Where armies are, and what being there is worth. Pure.
//
// An army exists while its faction is at war (tick/armyTick.ts moves it).
// Every other time a faction's soldiers are at home, which is `seatOf`.

import { coverOf } from './terrain'
import { stableHash } from './tick/types'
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

/** What one side brings to the ground it is fighting over. Whoever holds that
 *  ground has the good of it. */
export function sideStrength(
  side: Array<{ id: string; military: number; army?: { turnArrived: number | null } | null }>,
  over: { terrain: string | null; ownerFactionId: string | null } | null | undefined
): number {
  const holds = !!over?.ownerFactionId && side.some((f) => f.id === over.ownerFactionId)
  return Math.round(side.reduce((sum, f) => sum + fieldStrength(f), 0) * (holds ? coverOf(over.terrain) : 1))
}

/** Whose ground an army is on, as far as its own war goes. */
export function hostileGround(
  factionId: string, holderId: string | null, war: { participants: Array<{ factionId: string; side: string }> } | undefined
): 'OWN' | 'FRIENDLY' | 'ENEMY' | 'STRANGERS' {
  if (holderId === factionId) return 'OWN'
  const side = (id: string | null) => war?.participants.find((p) => p.factionId === id)?.side
  const theirs = side(holderId)
  return !theirs ? 'STRANGERS' : theirs === side(factionId) ? 'FRIENDLY' : 'ENEMY'
}

export interface Move { before: Position; after: Position }

/** How far along its road an army was, counted from the end whose id sorts first. */
function stretch({ before, after }: Move): { road: string; from: number; to: number } | null {
  const next = before.nextLocationId ?? after.nextLocationId ?? (after.locationId !== before.locationId ? after.locationId : null)
  if (!next) return null
  const [a, b] = [before.locationId, next].sort()
  const length = before.nextLocationId ? before.roadLength : after.nextLocationId ? after.roadLength : null
  // A road covered in one turn is as long as it is: from one end to the other.
  const gone = (p: Position) => (p.locationId !== before.locationId ? 1 : p.nextLocationId ? 1 - p.roadLeft / (length || 1) : 0)
  const along = (p: Position) => (before.locationId === a ? gone(p) : 1 - gone(p))
  return { road: `${a} ${b}`, from: along(before), to: along(after) }
}

const resting = (p: Position) => (p.nextLocationId ? null : p.locationId)
const moved = ({ before, after }: Move) =>
  before.locationId !== after.locationId || before.nextLocationId !== after.nextLocationId || before.roadLeft !== after.roadLeft

/** Where two armies ran into each other this turn, if they did. Two that have
 *  been facing each other since before do not meet again by standing there. */
export function meeting(one: Move, other: Move): { at: string } | { between: [string, string] } | null {
  if (!moved(one) && !moved(other)) return null
  const a = stretch(one), b = stretch(other)
  if (a && b && a.road === b.road) {
    const before = a.from - b.from, after = a.to - b.to
    // Level at the start is setting out together, which enemies do not.
    if (before !== 0 && before * after <= 0) {
      const at = resting(one.after)
      return at && at === resting(other.after) ? { at } : { between: a.road.split(' ') as [string, string] }
    }
  }
  const at = resting(one.after)
  return at && at === resting(other.after) ? { at } : null
}

const LUCK = 0.2
const SHIFT = 12
const LOSSES = { won: 3, lost: 8 }

export interface Fighter { factionId: string; military: number; cover: number }
export interface Battle { won: string; lost: string; losses: typeof LOSSES; shift: number }

/** One day's fighting. The stronger usually wins, and never by luck alone when
 *  far the stronger. */
export function fight(one: Fighter, other: Fighter, seed: string): Battle {
  const [a, b] = [one, other].sort((x, y) => x.factionId.localeCompare(y.factionId))
  const luck = (f: Fighter) => 1 - LUCK / 2 + LUCK * ((stableHash(`${seed}:${f.factionId}`) % 1000) / 1000)
  const [won, lost] = a.military * a.cover * luck(a) >= b.military * b.cover * luck(b) ? [a, b] : [b, a]
  return { won: won.factionId, lost: lost.factionId, losses: LOSSES, shift: SHIFT }
}

/** The beaten go back the way they came, or, driven out of a place they were
 *  already in, toward home. An army beaten at home shuts the gates. */
export function fallBack({ before, after }: Move, met: NonNullable<ReturnType<typeof meeting>>, home: string | null, edges: AdjacencyEdge[]): Position {
  const rest = (locationId: string): Position => ({ locationId, nextLocationId: null, roadLeft: 0, roadLength: 0 })
  if ('between' in met) {
    const gone = before.nextLocationId ? before.roadLength - before.roadLeft : 0
    return gone > 0 ? { locationId: before.nextLocationId!, nextLocationId: before.locationId, roadLeft: gone, roadLength: before.roadLength } : rest(before.locationId)
  }
  const cameFrom = before.locationId !== met.at ? before.locationId : null
  const back = cameFrom ?? (home && home !== met.at ? shortestPath(edges, met.at, home)?.path[1] : null)
  if (!back) return after
  const length = (cameFrom && before.roadLength) || Math.max(1, Math.min(...edges
    .filter((e) => (e.locationAId === back && e.locationBId === met.at) || (e.locationBId === back && e.locationAId === met.at)).map((e) => e.distance), TRACKLESS))
  return { locationId: met.at, nextLocationId: back, roadLeft: length, roadLength: length }
}

/** Whoever wins a fight on the road is held up by it, short of the end. */
export function holdTheRoad({ before, after }: Move): Position {
  if (after.nextLocationId || after.locationId === before.locationId) return after
  return { locationId: before.locationId, nextLocationId: after.locationId, roadLeft: 1, roadLength: before.roadLength || 1 }
}
