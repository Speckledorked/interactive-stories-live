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
