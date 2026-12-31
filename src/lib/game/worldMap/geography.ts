// Turning what is known of a world's geography into spots on the map. Pure.
//
// Three things can say where a place is, and the surest wins: the wiki's own
// interactive map, what is written ("Greywatch lies north of the Fen"), and a
// rough sketch of the whole world. The sketch is stretched to fit the map,
// then nudged until everything written about it holds.

import { roughness } from '../terrain'
import { ROAD_UNIT, steady, type Spot } from './layout'

export const TERRAINS = ['coast', 'island', 'plains', 'forest', 'hills', 'mountains', 'desert', 'swamp', 'snow', 'river', 'underground', 'sky'] as const
export type Terrain = (typeof TERRAINS)[number]
export const HEADINGS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const
export type Heading = (typeof HEADINGS)[number]

/** `from` lies `is` of `of`. */
export interface Bearing { from: string; is: Heading; of: string }

/** How far apart neighbours end up, near enough. */
export const SPREAD = 150
const ELBOW_ROOM = 85
/** How far north of a place something must be to look north of it. */
const CLEARLY = 45
const ROUNDS = 200

const apart = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)

/** Stretch and shift that best carries one set of spots onto another. Null
 *  when too few are shared to tell, or they plainly do not agree. */
export function fitOnto(from: Map<string, Spot>, to: Map<string, Spot>): ((s: Spot) => Spot) | null {
  const shared = [...from.keys()].filter((id) => to.has(id))
  if (shared.length < 2) return null
  const middle = (spots: Map<string, Spot>) => ({
    x: shared.reduce((t, id) => t + spots.get(id)!.x, 0) / shared.length,
    y: shared.reduce((t, id) => t + spots.get(id)!.y, 0) / shared.length,
  })
  const a = middle(from)
  const b = middle(to)
  let along = 0, size = 0
  for (const id of shared) {
    const p = from.get(id)!, q = to.get(id)!
    along += (p.x - a.x) * (q.x - b.x) + (p.y - a.y) * (q.y - b.y)
    size += (p.x - a.x) ** 2 + (p.y - a.y) ** 2
  }
  const scale = size > 0 ? along / size : 0
  if (scale <= 0) return null
  return (s) => ({ x: b.x + (s.x - a.x) * scale, y: b.y + (s.y - a.y) * scale })
}

/** The usual distance from a place to the one nearest it. */
export function usualGap(spots: Spot[]): number {
  const gaps = spots.map((s, i) => Math.min(...spots.flatMap((o, j) => (i === j ? [] : [apart(s, o)])))).filter((d) => Number.isFinite(d) && d > 0).sort((a, b) => a - b)
  return gaps[Math.floor(gaps.length / 2)] ?? 0
}

export interface Arrangement {
  ids: string[]
  /** Rough positions, x east and y south, in any units. */
  sketch: Map<string, Spot>
  /** Positions taken from a real map, x east and y south, in any units. */
  charted: Map<string, Spot>
  bearings: Bearing[]
  /** Which places belong together, for placing one nothing else is known of. */
  regionOf: Map<string, string | null>
  /** Already on our map and staying put. */
  fixed: Map<string, Spot>
}

export interface Arranged {
  spots: Map<string, Spot>
  /** Carries anything else sketched (the seas) into the same frame. */
  carry: (s: Spot) => Spot
}

export function arrange({ ids, sketch, charted, bearings, regionOf, fixed }: Arrangement): Arranged {
  const order = [...new Set(ids)].sort()

  // One frame for everything: the real map's where there is one.
  let raw = new Map(sketch)
  let carry = (s: Spot): Spot => s
  const onto = fitOnto(sketch, charted)
  // A sketch that does not agree with the real map at all gives way to it.
  const trusted = onto !== null || (charted.size >= 2 && charted.size * 2 >= order.length)
  if (onto) {
    raw = new Map([...sketch].map(([id, s]) => [id, onto(s)]))
    for (const [id, s] of charted) raw.set(id, s)
    carry = onto
  } else if (trusted) {
    raw = new Map(charted)
  }

  // Then ours.
  const home = fitOnto(raw, fixed)
  if (home) {
    const before = carry
    carry = (s) => home(before(s))
    raw = new Map([...raw].map(([id, s]) => [id, home(s)]))
  } else {
    const all = [...raw.values()]
    const gap = usualGap(all)
    const scale = gap > 0 ? SPREAD / gap : ROAD_UNIT
    const mid = all.length > 0
      ? { x: all.reduce((t, s) => t + s.x, 0) / all.length, y: all.reduce((t, s) => t + s.y, 0) / all.length }
      : { x: 0, y: 0 }
    const settled = [...fixed.values()]
    const at = settled.length > 0
      ? { x: settled.reduce((t, s) => t + s.x, 0) / settled.length, y: settled.reduce((t, s) => t + s.y, 0) / settled.length }
      : { x: 0, y: 0 }
    const before = carry
    const place = (s: Spot) => ({ x: at.x + (s.x - mid.x) * scale, y: at.y + (s.y - mid.y) * scale })
    carry = (s) => place(before(s))
    raw = new Map([...raw].map(([id, s]) => [id, place(s)]))
  }

  const spots = new Map<string, Spot>()
  for (const id of order) {
    const known = fixed.get(id) ?? raw.get(id)
    if (known) spots.set(id, known)
  }
  // A place nothing was sketched for goes in among its own region, or by
  // whatever it is written to be near.
  for (const id of order) {
    if (spots.has(id)) continue
    const named = bearings.flatMap((b) => (b.from === id ? [b.of] : b.of === id ? [b.from] : [])).flatMap((o) => spots.get(o) ?? [])
    const region = regionOf.get(id)
    const kin = region ? order.filter((o) => o !== id && regionOf.get(o) === region).flatMap((o) => spots.get(o) ?? []) : []
    const near = named.length > 0 ? named : kin.length > 0 ? kin : [...spots.values()]
    const angle = steady(id) * Math.PI * 2
    const mid = near.length > 0
      ? { x: near.reduce((t, s) => t + s.x, 0) / near.length, y: near.reduce((t, s) => t + s.y, 0) / near.length }
      : { x: 0, y: 0 }
    spots.set(id, { x: mid.x + Math.cos(angle) * SPREAD, y: mid.y + Math.sin(angle) * SPREAD })
  }

  // What is sure does not give way to what is not.
  const firm = (id: string) => fixed.has(id) || (trusted && charted.has(id))
  const shift = (a: string, b: string, dx: number, dy: number) => {
    const share = firm(a) ? (firm(b) ? null : [0, 1]) : firm(b) ? [1, 0] : [0.5, 0.5]
    if (!share) return false
    const p = spots.get(a)!, q = spots.get(b)!
    spots.set(a, { x: p.x + dx * share[0], y: p.y + dy * share[0] })
    spots.set(b, { x: q.x - dx * share[1], y: q.y - dy * share[1] })
    return true
  }
  const written = bearings.filter((b) => b.from !== b.of && spots.has(b.from) && spots.has(b.of))
  for (let round = 0; round < ROUNDS; round++) {
    let moved = false
    // Written directions that contradict each other would pull forever, so
    // they stop being heard before the end and elbow room has the last word.
    if (round < ROUNDS * 0.75) {
      for (const { from, is, of } of written) {
        const p = spots.get(from)!, q = spots.get(of)!
        const wantY = is.startsWith('north') ? -CLEARLY : is.startsWith('south') ? CLEARLY : null
        const wantX = is.endsWith('east') ? CLEARLY : is.endsWith('west') ? -CLEARLY : null
        const short = (is_: number, want: number | null) => (want === null ? 0 : want > 0 ? Math.max(0, want - is_) : Math.min(0, want - is_))
        const dx = short(p.x - q.x, wantX)
        const dy = short(p.y - q.y, wantY)
        if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && shift(from, of, dx, dy)) moved = true
      }
    }
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const p = spots.get(order[i])!, q = spots.get(order[j])!
        const is = apart(p, q)
        if (is >= ELBOW_ROOM) continue
        const angle = is > 0.01 ? Math.atan2(p.y - q.y, p.x - q.x) : steady(order[i]) * Math.PI * 2
        const push = ELBOW_ROOM - is + 1
        if (shift(order[i], order[j], Math.cos(angle) * push, Math.sin(angle) * push)) moved = true
      }
    }
    if (!moved) break
  }

  const tidy = (n: number) => Math.round(n * 10) / 10
  return { spots: new Map(order.map((id) => [id, { x: tidy(spots.get(id)!.x), y: tidy(spots.get(id)!.y) }])), carry }
}

/** The longest a road may be. Every tick that measures one was tuned to this. */
const LONGEST = 15

/**
 * Roads for places whose spots are known. Two are joined when no third place
 * is nearer to both of them, which joins everywhere up, never crosses a road
 * over another, and leaves the long way round being the long way round.
 */
export function roadsBetween(places: Array<Spot & { id: string; terrain?: string | null }>): Array<{ locationAId: string; locationBId: string; distance: number }> {
  const roads: Array<{ locationAId: string; locationBId: string; distance: number }> = []
  for (let i = 0; i < places.length; i++) {
    for (let j = i + 1; j < places.length; j++) {
      const a = places[i], b = places[j]
      const long = apart(a, b)
      if (places.some((c) => c !== a && c !== b && Math.max(apart(a, c), apart(b, c)) < long)) continue
      const [locationAId, locationBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id]
      roads.push({ locationAId, locationBId, distance: Math.min(LONGEST, Math.max(1, Math.round((long / SPREAD) * roughness(a.terrain, b.terrain)))) })
    }
  }
  return roads
}

export const plainName = (name: string) => name.toLowerCase().replace(/^the /, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The wiki map that shows the most of these places, as spots by id. One map
 *  only: two maps of one wiki are rarely drawn to the same scale. */
export function chartedOn(
  places: Array<{ id: string; name: string }>,
  maps: Array<{ markers: Array<{ name: string; x: number; y: number }> }>
): Map<string, Spot> {
  let best = new Map<string, Spot>()
  for (const { markers } of maps) {
    const by = new Map<string, Spot[]>()
    for (const m of markers) by.set(plainName(m.name), [...(by.get(plainName(m.name)) ?? []), { x: m.x, y: m.y }])
    const found = new Map<string, Spot>()
    for (const p of places) {
      // A name marked in several spots ("Treasure chest") is not one place.
      const at = by.get(plainName(p.name)) ?? []
      if (at.length > 0 && at.every((s) => s.x === at[0].x && s.y === at[0].y)) found.set(p.id, at[0])
    }
    if (found.size > best.size) best = found
  }
  return best.size >= 2 ? best : new Map()
}
