// The hand that draws the world map: ink on parchment. Everything here is in
// map units, worked out from the same spots every time, so the map looks
// drawn once and not generated on each visit.

import { steady, type Spot } from '@/lib/game/worldMap/layout'
import type { Edge } from '@/lib/game/worldMap/land'
import type { PlaceKind } from '@/lib/game/worldMap/kinds'

const INK = 'var(--map-ink)'
const PAPER = 'var(--map-land)'

/** Smooth noise from -1 to 1, the same at the same spot. */
function drift(x: number, y: number, seed: number): number {
  const at = (i: number, j: number) => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 2246822519)
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1
  }
  const i = Math.floor(x), j = Math.floor(y)
  const ease = (t: number) => t * t * (3 - 2 * t)
  const u = ease(x - i), v = ease(y - j)
  const top = at(i, j) + (at(i + 1, j) - at(i, j)) * u
  const low = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u
  return top + (low - top) * v
}

/** Where a spot on a coast or border really runs. Two lands that share a
 *  border bend it the same way, because only the spot decides. */
const bent = ({ x, y }: Spot): Spot => ({
  x: x + 15 * drift(x / 62, y / 62, 1) + 5 * drift(x / 19, y / 19, 2),
  y: y + 15 * drift(x / 62, y / 62, 3) + 5 * drift(x / 19, y / 19, 4),
})

const STRIDE = 9
/** A straight edge as the wandering line it is drawn as. */
export function wander({ from, to }: Pick<Edge, 'from' | 'to'>): Spot[] {
  const steps = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / STRIDE))
  return Array.from({ length: steps + 1 }, (_, i) => bent({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }))
}

export const line = (spots: Spot[]) => `M${spots.map((s) => `${s.x.toFixed(1)} ${s.y.toFixed(1)}`).join('L')}`
export const outline = (edges: Edge[]) => `${line(edges.flatMap((e) => wander(e).slice(0, -1)))}Z`

/** A stretch of the road between two places, which bows a little one way or
 *  the other. The same road whichever end you start from. */
export function road(a: Spot & { id: string }, b: Spot & { id: string }, from = 0, to = 1): Spot[] {
  if (a.id > b.id) return road(b, a, 1 - to, 1 - from).reverse()
  const bow = (steady(`${a.id}~${b.id}`) - 0.5) * 0.28
  const mid = { x: (a.x + b.x) / 2 - (b.y - a.y) * bow, y: (a.y + b.y) / 2 + (b.x - a.x) * bow }
  return Array.from({ length: 13 }, (_, i) => {
    const t = from + ((to - from) * i) / 12
    return { x: (1 - t) ** 2 * a.x + 2 * t * (1 - t) * mid.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * t * (1 - t) * mid.y + t * t * b.y }
  })
}

type Sketch = Array<{ d: string; as: 'body' | 'line' | 'solid' }>
const body = (d: string) => ({ d, as: 'body' as const })
const stroke = (d: string) => ({ d, as: 'line' as const })
const solid = (d: string) => ({ d, as: 'solid' as const })

/** Drawn standing on 0,0, a few of each so no two neighbours match. */
const LAND: Record<string, { each: number; art: Sketch[] }> = {
  mountains: { each: 3, art: [
    [body('M-19 0L-10 -17L-6 -13L1 -29L8 -15L11 -18L21 0'), stroke('M1 -29L4 -19L2 -13L7 -6M4 -21L9 -12M6 -14L12 -5M-10 -17L-8 -9L-10 -4')],
    [body('M-16 0L-3 -24L2 -18L6 -21L17 0'), stroke('M-3 -24L0 -15L-2 -9L3 -3M0 -17L5 -9M4 -12L9 -4')],
  ] },
  snow: { each: 3, art: [
    [body('M-18 0L-2 -28L4 -20L8 -23L19 0'), stroke('M-9 -15L-6 -18L-4 -14L-1 -18L2 -13L5 -17L8 -13L11 -16M4 -8L8 -2M8 -9L12 -3')],
    [body('M-14 0L0 -22L14 0'), stroke('M-6 -12L-3 -9L0 -13L3 -9L6 -12M4 -5L7 -1')],
  ] },
  hills: { each: 4, art: [
    [body('M-16 0Q-7 -14 3 0M-3 -5Q6 -15 16 0'), stroke('M8 -8Q11 -5 12 -2')],
    [body('M-12 0Q0 -15 12 0'), stroke('M4 -7Q7 -5 8 -2')],
  ] },
  forest: { each: 6, art: [
    [stroke('M0 0V-6'), body('M-7 -5C-11 -9 -7 -14 -4 -14C-3 -20 5 -20 5 -14C10 -13 10 -6 6 -5Z'), stroke('M3 -8C6 -9 6 -11 5 -12')],
    [stroke('M0 0V-5'), body('M-6 -4L-3 -9H-5L-1.5 -14H-3L0 -20L3 -14H1.5L5 -9H3L6 -4Z'), stroke('M2 -6H4M1.5 -11H3')],
  ] },
  desert: { each: 3, art: [
    [stroke('M-17 0Q-8 -9 0 -2Q8 -10 18 0M-6 5Q2 0 9 5')],
    [stroke('M-12 0Q-2 -8 11 0M-11 4H-8M-3 4H0M5 5H8')],
  ] },
  swamp: { each: 4, art: [[stroke('M-11 0H11M-6 3H4M-5 0V-8M-2 0L-3 -6M0 0V-10M3 0L4 -6M6 0V-7')]] },
  river: { each: 2, art: [[stroke('M-15 0Q-10 -5 -5 0T5 0T15 0M-9 5Q-4 1 1 5T10 5')]] },
  plains: { each: 2, art: [[stroke('M-6 0L-8 -5M-5 0V-7M-4 0L-2 -5M6 3L4 -2M7 3V-4M8 3L10 -2')]] },
  underground: { each: 1, art: [[body('M-14 0C-13 -16 13 -16 14 0Z'), solid('M-5 0C-5 -9 5 -9 5 0Z')]] },
}

export interface Drawn { key: string; x: number; y: number; art: Sketch; flip: boolean }

/** What grows or stands on one piece of land, clear of the places and roads
 *  that need the room. */
export function scenery(piece: Spot & { id: string }, own: boolean, terrain: string | null, clear: Spot[]): Drawn[] {
  const kind = terrain && Object.hasOwn(LAND, terrain) ? LAND[terrain] : null
  if (!kind) return []
  const turn = steady(piece.id) * Math.PI * 2
  return Array.from({ length: kind.each + (own ? 2 : 0) }, (_, i) => {
    const key = `${piece.id}-${i}`
    const angle = turn + i * 2.4
    const out = own ? 44 + 22 * steady(key) : 32 * Math.sqrt((i + 0.4) / kind.each)
    return {
      key, x: piece.x + Math.cos(angle) * out, y: piece.y + Math.sin(angle) * out,
      art: kind.art[Math.floor(steady(`${key}!`) * kind.art.length)], flip: false,
    }
  }).filter((s) => clear.every((c) => Math.abs(c.x - s.x) > 24 || c.y - s.y > 22 || s.y - c.y > 34))
}

const TOWN: Record<PlaceKind | 'big' | 'fallen', Sketch> = {
  city: [
    body('M-13 0V-7L-9 -11L-5 -7V0ZM3 0V-6L8 -11L13 -6V0Z'), body('M-5 0V-9L0 -15L5 -9V0Z'), solid('M-1.5 0V-4H1.5V0Z'), stroke('M8 -5V-3M-9 -5V-3M0 -15V-18'),
  ],
  big: [
    body('M-20 0V-7L-15 -12L-11 -8V0ZM11 0V-8L15 -12L20 -7V0Z'), body('M-12 0V-14L-8.5 -20L-5 -14V0ZM5 0V-12L9 -17L13 -12V0Z'), body('M-5 0V-17L0 -27L5 -17V0Z'),
    solid('M-2 0V-5Q0 -8 2 -5V0Z'), stroke('M0 -27V-31L5 -29.5L0 -28M-8.5 -11V-8M9 -9V-6M0 -16V-13M-15 -6V-3M15 -6V-3'),
  ],
  stronghold: [
    body('M-9 0V-11H9V0Z'), body('M-15 0V-17H-13V-15H-11V-17H-9V-15H-7V0ZM7 0V-15H9V-17H11V-15H13V-17H15V0Z'), body('M-5 -11V-19H-3V-17H-1V-19H1V-17H3V-19H5V-11Z'),
    solid('M-2.5 0V-5Q0 -8 2.5 -5V0Z'), stroke('M-11 -10V-7M11 -10V-7M0 -19V-26L6 -24L0 -22'),
  ],
  ruin: [
    body('M-13 0V-13H-9V0ZM-3 0V-9L-1 -11L1 -8V0ZM8 0V-15H12V0Z'), stroke('M-15 0H15M-14 -13H-8M7 -15H13M-12 -17L-4 -15M3 0L6 -3'),
  ],
  holy: [
    body('M-3 0V-9L5 -14L13 -9V0Z'), body('M-11 0V-13L-7 -23L-3 -13V0Z'), solid('M3.500 0V-4Q5 -6 6.500 -4V0Z'), stroke('M-7 -23V-29M-9 -27H-5M-7 -10V-7'),
  ],
  wild: [
    stroke('M-6 0V-5M6 0V-5'), body('M-12 -4L-9 -9H-11L-6 -19L-1 -9H-3L0 -4ZM0 -4L3 -9H1L6 -17L11 -9H9L12 -4Z'),
  ],
  other: [body('M-7 0V-8L0 -15L7 -8V0Z'), solid('M-1.500 0V-5H1.500V0Z')],
  fallen: [
    body('M-13 0V-12L-10 -9L-8 -14L-5 -8V0ZM5 0V-10L8 -6L10 -11L13 -8V0Z'), stroke('M-16 0H16M-3 0L0 -4L3 0M-9 -14C-13 -19 -5 -21 -9 -27M9 -12C6 -16 12 -18 9 -23'),
  ],
}

function Strokes({ art, wide = 1.3 }: { art: Sketch; wide?: number }) {
  return (
    <>
      {art.map((s, i) => (
        <path key={i} d={s.d} fill={{ body: PAPER, line: 'none', solid: INK }[s.as]} stroke={INK} strokeWidth={s.as === 'line' ? wide * 0.8 : wide} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </>
  )
}

export const Scenery = ({ drawn }: { drawn: Drawn[] }) => (
  <g opacity={0.72}>
    {/* From the top down, so nearer ones stand in front. */}
    {[...drawn].sort((a, b) => a.y - b.y).map((s) => (
      <g key={s.key} transform={`translate(${s.x.toFixed(1)} ${s.y.toFixed(1)})`}><Strokes art={s.art} wide={1.1} /></g>
    ))}
  </g>
)

/** A place, drawn as what it is. Its foot is a little below its spot. */
export function PlaceArt({ kind, size, fallen }: { kind: PlaceKind; size: number; fallen: boolean }) {
  const art = fallen ? TOWN.fallen : kind === 'city' && size === 3 ? TOWN.big : TOWN[kind]
  return (
    <g transform={`translate(0 8) scale(${0.82 + size * 0.1})`}>
      <g stroke={PAPER} strokeWidth={6} strokeLinejoin="round" fill={PAPER}>{art.map((s, i) => <path key={i} d={s.d} fill={s.as === 'line' ? 'none' : PAPER} />)}</g>
      <Strokes art={art} />
    </g>
  )
}

/** The rose, where the map has nothing else. */
export function Compass({ x, y }: Spot) {
  const point = (turn: number, long: number, wide: number) => (
    <g key={turn} transform={`rotate(${turn})`}>
      <path d={`M0 ${-long}L${wide} ${-wide}L0 0Z`} fill={INK} />
      <path d={`M0 ${-long}L${-wide} ${-wide}L0 0Z`} fill="var(--map-sea)" />
    </g>
  )
  return (
    <g transform={`translate(${x} ${y})`} stroke={INK} strokeWidth={1} strokeLinejoin="round" opacity={0.8} aria-hidden="true">
      <circle r={25} fill="none" /><circle r={28} fill="none" strokeWidth={0.6} />
      {[45, 135, 225, 315].map((t) => point(t, 24, 5))}
      {[0, 90, 180, 270].map((t) => point(t, 42, 7))}
      <text y={-47} textAnchor="middle" fontSize={16} stroke="none" fill={INK} className="font-display">N</text>
    </g>
  )
}
