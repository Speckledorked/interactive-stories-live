import { describe, it, expect } from 'vitest'
import { arrange, chartedOn, fitOnto, roadsBetween, type Arrangement } from '../geography'
import { placeKind } from '../kinds'
import { groundBetween } from '../land'
import type { Spot } from '../layout'

const spots = (o: Record<string, [number, number]>) => new Map(Object.entries(o).map(([id, [x, y]]) => [id, { x, y }]))
const apart = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)
const world = (over: Partial<Arrangement>): Arrangement =>
  ({ ids: [...(over.sketch?.keys() ?? [])], sketch: new Map(), charted: new Map(), bearings: [], regionOf: new Map(), fixed: new Map(), ...over })

describe('arrange', () => {
  const sketch = spots({ a: [10, 10], b: [50, 12], c: [48, 60], d: [90, 90] })

  it('keeps the shape of the sketch', () => {
    const { spots: at } = arrange(world({ sketch }))
    expect(at.get('a')!.x).toBeLessThan(at.get('b')!.x)
    expect(at.get('d')!.y).toBeGreaterThan(at.get('c')!.y)
    expect(apart(at.get('a')!, at.get('b')!) / apart(at.get('b')!, at.get('c')!)).toBeCloseTo(40 / 48, 0)
  })

  it('believes what is written over the sketch', () => {
    const { spots: at } = arrange(world({ sketch, bearings: [{ from: 'c', is: 'north', of: 'b' }] }))
    expect(at.get('c')!.y).toBeLessThan(at.get('b')!.y)
  })

  it('believes a real map over what is written', () => {
    const charted = spots({ a: [0, 0], b: [100, 0], c: [100, 100] })
    const { spots: at } = arrange(world({ sketch, charted, bearings: [{ from: 'c', is: 'north', of: 'b' }] }))
    const across = apart(at.get('a')!, at.get('b')!)
    expect(apart(at.get('b')!, at.get('c')!) / across).toBeCloseTo(1, 2)
    expect(at.get('c')!.y).toBeGreaterThan(at.get('b')!.y)
    expect(at.get('d')!.x).toBeGreaterThan(at.get('c')!.x)
  })

  it('never moves what is staying put', () => {
    const fixed = spots({ a: [0, 0], b: [300, 0] })
    const { spots: at } = arrange(world({ sketch, fixed, bearings: [{ from: 'a', is: 'east', of: 'b' }] }))
    expect([at.get('a'), at.get('b')]).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }])
    expect(at.get('c')!.y).toBeGreaterThan(100)
  })

  it('gives everything room, even places sketched on one spot or contradicted', () => {
    const { spots: at } = arrange(world({
      sketch: spots({ a: [5, 5], b: [5, 5], c: [5, 5] }), ids: ['a', 'b', 'c', 'lost'],
      bearings: [{ from: 'a', is: 'north', of: 'b' }, { from: 'b', is: 'north', of: 'a' }],
    }))
    const all = [...at.values()]
    expect(all).toHaveLength(4)
    all.forEach((p, i) => all.slice(i + 1).forEach((q) => expect(apart(p, q)).toBeGreaterThan(75)))
  })

  it('copes with one place, and with none', () => {
    expect(arrange(world({ ids: ['a'] })).spots.size).toBe(1)
    expect(arrange(world({})).spots.size).toBe(0)
  })
})

describe('fitOnto', () => {
  it('refuses a fit that would turn the world over', () => {
    expect(fitOnto(spots({ a: [0, 0], b: [10, 10] }), spots({ a: [10, 10], b: [0, 0] }))).toBeNull()
    expect(fitOnto(spots({ a: [0, 0] }), spots({ a: [1, 1] }))).toBeNull()
  })
})

describe('roadsBetween', () => {
  const places = Array.from({ length: 24 }, (_, i) => ({ id: `p${i}`, x: (i * 137) % 900, y: (i * 251) % 700 }))
  it('joins everywhere up without joining everything to everything', () => {
    const roads = roadsBetween(places)
    expect(roads.length).toBeLessThan(places.length * 2)
    const next = new Map<string, string[]>()
    for (const r of roads) { next.set(r.locationAId, [...(next.get(r.locationAId) ?? []), r.locationBId]); next.set(r.locationBId, [...(next.get(r.locationBId) ?? []), r.locationAId]) }
    const seen = new Set(['p0']); const queue = ['p0']
    while (queue.length) for (const n of next.get(queue.shift()!) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n) }
    expect(seen.size).toBe(places.length)
    expect(roads.every((r) => r.locationAId < r.locationBId && r.distance >= 1 && r.distance <= 10)).toBe(true)
  })
})

describe('chartedOn', () => {
  const places = [{ id: 'k', name: "King's Landing" }, { id: 'w', name: 'The Wall' }, { id: 'x', name: 'Chest' }]
  const mark = (name: string, x: number, y: number) => ({ name, x, y })
  it('uses the map that shows the most, and not a name marked all over it', () => {
    const at = chartedOn(places, [
      { markers: [mark("King's Landing", 1, 1)] },
      { markers: [mark('Kings Landing', 0, 0), mark("King's Landing", 5, 9), mark('Wall', 4, 1), mark('Chest', 1, 1), mark('Chest', 2, 2)] },
    ])
    expect(at).toEqual(spots({ k: [5, 9], w: [4, 1] }))
  })
  it('makes nothing of a single match', () => expect(chartedOn(places, [{ markers: [mark('Wall', 1, 1)] }]).size).toBe(0))
})

describe('groundBetween', () => {
  const p = (id: string, x: number, y: number, landmass: string | null, terrain: string | null = null) => ({ id, x, y, landmass, terrain })
  const ring = Array.from({ length: 10 }, (_, i) => p(`r${i}`, Math.cos(i / 10 * 6.283) * 400, Math.sin(i / 10 * 6.283) * 400, 'Main'))
  it('fills the middle of a land, except where a sea is', () => {
    expect(groundBetween(ring, []).some((g) => Math.hypot(g.x, g.y) < 100)).toBe(true)
    expect(groundBetween(ring, [{ x: 0, y: 0 }]).every((g) => Math.hypot(g.x, g.y) >= 120)).toBe(true)
  })
  it('keeps two lands, and an island, apart', () => {
    const ground = groundBetween([p('a', 0, 0, 'West'), p('b', 0, 300, 'West'), p('c', 700, 0, 'East'), p('d', 700, 300, 'East'), p('i', 350, 150, null, 'island')], [])
    expect(ground.length).toBeGreaterThan(0)
    expect(ground.every((g) => g.x < 200 || g.x > 500)).toBe(true)
  })
  it('stays a bounded amount of work for a vast land', () => {
    expect(groundBetween([p('a', 0, 0, 'W'), p('b', 9000, 0, 'W'), p('c', 0, 9000, 'W'), p('d', 9000, 9000, 'W')], []).length).toBeLessThan(800)
  })
})

describe('placeKind', () => {
  it.each([['fortress', 'X', 'stronghold'], ['landmark', 'Kel Marsh', 'wild'], [null, 'Saint Orrin Abbey', 'holy'], ['city', 'Castle Rock', 'city'], [null, 'Elsewhere', 'other']])(
    '%s %s is %s', (type, name, kind) => expect(placeKind(type, name)).toBe(kind))
})
