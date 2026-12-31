// A map picture an admin brought: where places go on it. Pure.
//
// The picture sits with its top left corner at 0,0 of the map, stretched so
// that neighbouring places end up as far apart as on a map the game draws.
// Roads and journeys are measured from there, so they need nothing special.

import { stableHash } from '../tick/types'
import { fitOnto, plainName, SPREAD, usualGap } from './geography'
import { steady, type Spot } from './layout'

/** A name written on the picture, in pixels. */
export interface PictureName { name: string; x: number; y: number }
export interface Picture { width: number; height: number; scale: number; names: PictureName[] }

const SMALLEST = 700
const LARGEST = 4500
const MARGIN = 40
const ELBOW_ROOM = 60

/** Map units to a pixel. */
export function scaleOf(width: number, height: number, pins: Spot[], places: number): number {
  const long = Math.max(width, height)
  const gap = pins.length >= 3 ? usualGap(pins) : 0
  const size = gap > 0 ? (long * SPREAD) / gap : SPREAD * 1.6 * Math.sqrt(Math.max(places, 9))
  return Math.min(LARGEST, Math.max(SMALLEST, size)) / long
}

/** Where the picture names this place, in map units. */
export function namedOn(picture: Picture, name: string): Spot | null {
  const at = picture.names.find((n) => plainName(n.name) === plainName(name))
  return at ? { x: tidy(at.x * picture.scale), y: tidy(at.y * picture.scale) } : null
}

/** Whether the picture has the name of a place just where the place is. */
export function isWritten(picture: Picture, name: string, at: Spot): boolean {
  const named = namedOn(picture, name)
  return named !== null && Math.hypot(named.x - at.x, named.y - at.y) < ELBOW_ROOM / 2
}

const tidy = (n: number) => Math.round(n * 10) / 10

export function keepOn({ width, height, scale }: Pick<Picture, 'width' | 'height' | 'scale'>, s: Spot): Spot {
  const within = (n: number, most: number) => tidy(Math.min(Math.max(n, Math.min(MARGIN, most / 2)), Math.max(most - MARGIN, most / 2)))
  return { x: within(s.x, width * scale), y: within(s.y, height * scale) }
}

/**
 * A spot on the picture for every place. Those in `pins` stay exactly there.
 * The rest keep the lie they had among them as well as can be, or go in by
 * others of their region.
 */
export function placeOnPicture({ ids, pins, old, regionOf, picture }: {
  ids: string[]; pins: Map<string, Spot>; old: Map<string, Spot>; regionOf: Map<string, string | null>
  picture: Pick<Picture, 'width' | 'height' | 'scale'>
}): Map<string, Spot> {
  const order = [...new Set(ids)].sort()
  const wide = picture.width * picture.scale, tall = picture.height * picture.scale
  const spots = new Map([...pins].filter(([id]) => order.includes(id)))
  const free = order.filter((id) => !spots.has(id))

  let carry = fitOnto(old, pins)
  const was = order.flatMap((id) => old.get(id) ?? [])
  if (!carry && pins.size < 2 && was.length > 1) {
    // Nothing to line them up by: the whole of the old map onto the whole of the picture.
    const left = Math.min(...was.map((s) => s.x)), top = Math.min(...was.map((s) => s.y))
    const across = Math.max(...was.map((s) => s.x)) - left || 1, down = Math.max(...was.map((s) => s.y)) - top || 1
    const by = Math.min((wide * 0.8) / across, (tall * 0.8) / down)
    carry = (s) => ({ x: wide / 2 + (s.x - left - across / 2) * by, y: tall / 2 + (s.y - top - down / 2) * by })
  }
  for (const id of free) {
    const before = old.get(id)
    if (before && carry) { spots.set(id, keepOn(picture, carry(before))); continue }
    const region = regionOf.get(id)
    const kin = region ? [...pins].filter(([o]) => regionOf.get(o) === region).map(([, s]) => s) : []
    const angle = steady(id) * Math.PI * 2
    const mid = kin.length > 0
      ? { x: kin.reduce((t, s) => t + s.x, 0) / kin.length, y: kin.reduce((t, s) => t + s.y, 0) / kin.length }
      : { x: wide * (0.15 + 0.7 * steady(`${id}:x`)), y: tall * (0.15 + 0.7 * steady(`${id}:y`)) }
    spots.set(id, keepOn(picture, { x: mid.x + Math.cos(angle) * ELBOW_ROOM * 1.5, y: mid.y + Math.sin(angle) * ELBOW_ROOM * 1.5 }))
  }
  for (let round = 0; round < 80; round++) {
    let moved = false
    for (const id of free) {
      for (const other of order) {
        if (other === id) continue
        const a = spots.get(id)!, b = spots.get(other)!
        const is = Math.hypot(a.x - b.x, a.y - b.y)
        if (is >= ELBOW_ROOM) continue
        const angle = is > 0.01 ? Math.atan2(a.y - b.y, a.x - b.x) : steady(id) * Math.PI * 2
        const push = ELBOW_ROOM - is + 1
        spots.set(id, keepOn(picture, { x: a.x + Math.cos(angle) * push, y: a.y + Math.sin(angle) * push }))
        moved = true
      }
    }
    if (!moved) break
  }
  return spots
}

/** How far round a place they know of somebody knows the lie of the land. */
const IN_SIGHT = 230
const FADE = 50
/** How far short of a hidden place's own ground the picture stops. */
const CLEAR = 24

/**
 * How much of the picture shows, 0 to 255, a cell at a time. Ground belongs
 * to whichever place is nearest: what belongs to one they do not know of is
 * covered, so no name or drawing on the picture gives it away.
 */
export function uncovered(picture: Pick<Picture, 'width' | 'height' | 'scale'>, known: Spot[], hidden: Spot[], cells = 420): { width: number; height: number; data: Uint8Array } {
  const by = Math.max(picture.width, picture.height) / cells
  const width = Math.max(1, Math.round(picture.width / by)), height = Math.max(1, Math.round(picture.height / by))
  const data = new Uint8Array(width * height)
  const nearest = (spots: Spot[], x: number, y: number) => {
    let best = Infinity
    for (const s of spots) best = Math.min(best, (s.x - x) ** 2 + (s.y - y) ** 2)
    return Math.sqrt(best)
  }
  const ease = (n: number) => Math.min(1, Math.max(0, n))
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const x = ((col + 0.5) / width) * picture.width * picture.scale, y = ((row + 0.5) / height) * picture.height * picture.scale
      const near = nearest(known, x, y)
      if (near >= IN_SIGHT) continue
      data[row * width + col] = Math.round(255 * ease((IN_SIGHT - near) / FADE) * ease((nearest(hidden, x, y) - near - CLEAR) / FADE))
    }
  }
  return { width, height, data }
}

/** Names on the picture that are nowhere this viewer knows. */
export function hiddenNames(picture: Picture, knownNames: string[]): Spot[] {
  const known = new Set(knownNames.map(plainName))
  return picture.names.filter((n) => !known.has(plainName(n.name))).map((n) => ({ x: n.x * picture.scale, y: n.y * picture.scale }))
}

/** Changes whenever what the viewer may see of it does. */
export const pictureKey = (...of: unknown[]): string => stableHash(JSON.stringify(of)).toString(36)

export function readNames(stored: unknown): PictureName[] {
  return (Array.isArray(stored) ? stored : []).filter((n): n is PictureName => typeof n?.name === 'string' && Number.isFinite(n?.x) && Number.isFinite(n?.y))
}
