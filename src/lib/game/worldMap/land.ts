// The ground around each place, for drawing. Pure.
//
// Every place has the land nearer to it than to any other, out to a ragged
// coast. Side by side they make territories, and the edges between them are
// where borders go.

import { steady, type Spot } from './layout'

/** How far a place's land reaches when nothing is in the way. */
export const REACH = 92
const CORNERS = 28

export interface Edge {
  from: Spot
  to: Spot
  /** The place across it, or null where the land ends. */
  across: string | null
}

export function landAround(places: Array<Spot & { id: string }>): Map<string, Edge[]> {
  return new Map(places.map((place) => {
    const coast = Array.from({ length: CORNERS }, (_, i) => {
      const angle = (i / CORNERS) * Math.PI * 2
      const reach = REACH * (0.88 + 0.24 * steady(`${place.id}:${i}`))
      return { x: place.x + Math.cos(angle) * reach, y: place.y + Math.sin(angle) * reach }
    })
    let edges: Edge[] = coast.map((from, i) => ({ from, to: coast[(i + 1) % CORNERS], across: null }))
    for (const other of places) {
      if (other.id !== place.id && Math.hypot(other.x - place.x, other.y - place.y) < REACH * 2.3) edges = cut(edges, place, other)
    }
    return [place.id, edges]
  }))
}

/** Keep the side of the halfway line that is nearer to `place`. */
function cut(edges: Edge[], place: Spot, other: Spot & { id: string }): Edge[] {
  const nx = other.x - place.x
  const ny = other.y - place.y
  const half = (other.x ** 2 + other.y ** 2 - place.x ** 2 - place.y ** 2) / 2
  const past = (s: Spot) => s.x * nx + s.y * ny - half

  const kept: Edge[] = []
  let left: Spot | null = null
  let entered: Spot | null = null
  for (const edge of edges) {
    const a = past(edge.from)
    const b = past(edge.to)
    if (a > 0 && b > 0) continue
    if (a <= 0 && b <= 0) { kept.push(edge); continue }
    const t = a / (a - b)
    const at = { x: edge.from.x + (edge.to.x - edge.from.x) * t, y: edge.from.y + (edge.to.y - edge.from.y) * t }
    if (a <= 0) {
      kept.push({ ...edge, to: at })
      left = at
      if (entered) kept.push({ from: at, to: entered, across: other.id })
    } else {
      if (left) kept.push({ from: left, to: at, across: other.id })
      else entered = at
      kept.push({ ...edge, from: at })
    }
  }
  return kept
}

export interface Ground extends Spot {
  id: string
  /** The place whose land it is part of. */
  of: string
}

const STEP = 88
/** How much open water a named sea keeps around it. */
const OPEN_WATER = 120
const MOST_GROUND = 500

/**
 * Ground between places that share a landmass, so that a continent is one
 * coast and not a scatter of islands. Each piece belongs to the nearest place
 * and is drawn in with its land.
 */
export function groundBetween(places: Array<Spot & { id: string; landmass: string | null; terrain: string | null }>, seas: Spot[]): Ground[] {
  const lands = new Map<string, typeof places>()
  for (const p of places) {
    const land = p.landmass ?? (p.terrain === 'island' ? p.id : '')
    lands.set(land, [...(lands.get(land) ?? []), p])
  }
  const reach = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)
  const ground: Ground[] = []
  for (const [land, members] of lands) {
    if (members.length < 2) continue
    const others = places.filter((p) => !members.includes(p))
    const hull = hullOf(members)
    const x0 = Math.min(...members.map((p) => p.x)), x1 = Math.max(...members.map((p) => p.x))
    const y0 = Math.min(...members.map((p) => p.y)), y1 = Math.max(...members.map((p) => p.y))
    // A huge land gets coarser ground, never a slower page.
    const step = Math.max(STEP, Math.sqrt(((x1 - x0 + STEP) * (y1 - y0 + STEP)) / MOST_GROUND))
    for (let row = 0; y0 + row * step * 0.87 <= y1; row++) {
      for (let col = 0; x0 + col * step <= x1 + step / 2; col++) {
        const key = `${land}:${row}:${col}`
        const at = {
          x: x0 + (col + (row % 2) / 2) * step + (steady(`${key}x`) - 0.5) * step * 0.45,
          y: y0 + row * step * 0.87 + (steady(`${key}y`) - 0.5) * step * 0.45,
        }
        if (!within(hull, at)) continue
        const [near] = [...members].sort((a, b) => reach(a, at) - reach(b, at))
        if (reach(near, at) < STEP * 0.75) continue
        if (others.some((o) => reach(o, at) < REACH * 2)) continue
        if (seas.some((s) => reach(s, at) < OPEN_WATER)) continue
        ground.push({ ...at, id: `ground:${key}`, of: near.id })
      }
    }
  }
  return ground
}

/** The corners of the smallest shape that holds them all, going round once. */
function hullOf(spots: Spot[]): Spot[] {
  const sorted = [...spots].sort((a, b) => a.x - b.x || a.y - b.y)
  const turn = (o: Spot, a: Spot, b: Spot) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const half = (list: Spot[]) => {
    const kept: Spot[] = []
    for (const s of list) {
      while (kept.length > 1 && turn(kept[kept.length - 2], kept[kept.length - 1], s) <= 0) kept.pop()
      kept.push(s)
    }
    return kept.slice(0, -1)
  }
  return [...half(sorted), ...half([...sorted].reverse())]
}

/** Inside the hull, or near enough to its edge to join two places across a gap. */
function within(hull: Spot[], at: Spot): boolean {
  let inside = hull.length > 2
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length]
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const along = Math.min(1, Math.max(0, ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / long ** 2))
    if (Math.hypot(at.x - a.x - along * (b.x - a.x), at.y - a.y - along * (b.y - a.y)) < STEP * 0.5) return true
    if ((b.x - a.x) * (at.y - a.y) - (b.y - a.y) * (at.x - a.x) < 0) inside = false
  }
  return inside
}
