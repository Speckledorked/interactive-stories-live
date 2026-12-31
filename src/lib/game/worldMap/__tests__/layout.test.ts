import { describe, it, expect } from 'vitest'
import { buildDefaultAdjacency } from '../../defaultAdjacency'
import { placeOnMap } from '../layout'
import { landAround } from '../land'

const ids = Array.from({ length: 14 }, (_, i) => `place-${String(i).padStart(2, '0')}`)
const edges = buildDefaultAdjacency(ids)
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

describe('placeOnMap', () => {
  const map = placeOnMap(ids, edges, new Map())

  it('gives every place its own room, and the same map every time', () => {
    expect(map.size).toBe(ids.length)
    for (const a of ids) for (const b of ids) if (a < b) expect(apart(map.get(a)!, map.get(b)!), `${a} ${b}`).toBeGreaterThan(60)
    expect(placeOnMap(ids, edges, new Map())).toEqual(map)
  })

  it('draws places a short road apart closer than places far apart', () => {
    const joined = new Set(edges.filter((e) => e.distance === 1).map((e) => `${e.locationAId}|${e.locationBId}`))
    const mean = (pairs: number[]) => pairs.reduce((t, n) => t + n, 0) / pairs.length
    const near: number[] = []
    const far: number[] = []
    for (const a of ids) for (const b of ids) if (a < b) (joined.has(`${a}|${b}`) ? near : far).push(apart(map.get(a)!, map.get(b)!))
    expect(mean(near)).toBeLessThan(mean(far) * 0.6)
  })

  it('fits a new place in near what it is joined to and moves nothing else', () => {
    const added = placeOnMap([...ids, 'new'], [...edges, { locationAId: 'new', locationBId: ids[3], distance: 1 }], map)
    expect([...added.keys()]).toEqual(['new'])
    expect(apart(added.get('new')!, map.get(ids[3])!)).toBeLessThan(250)
    expect(placeOnMap(ids, edges, map).size).toBe(0)
  })

  it('copes with a world that has no roads, and one that has no places', () => {
    const loose = placeOnMap(['a', 'b', 'c'], [], new Map())
    expect(loose.size).toBe(3)
    expect([...loose.values()].every((s) => Number.isFinite(s.x) && Number.isFinite(s.y))).toBe(true)
    expect(placeOnMap(['a'], [], new Map()).get('a')).toBeDefined()
    expect(placeOnMap([], [], new Map()).size).toBe(0)
  })
})

describe('landAround', () => {
  const places = [...placeOnMap(ids, edges, new Map())].map(([id, s]) => ({ id, ...s }))
  const land = landAround(places)

  it('is a closed shape around each place', () => {
    for (const [id, shape] of land) {
      expect(shape.length, id).toBeGreaterThan(2)
      shape.forEach((edge, i) => expect(apart(edge.to, shape[(i + 1) % shape.length].from), `${id} ${i}`).toBeLessThan(0.01))
    }
  })

  it('meets its neighbours along one shared border', () => {
    for (const [id, shape] of land) {
      for (const edge of shape.filter((e) => e.across && apart(e.from, e.to) > 1)) {
        const mid = { x: (edge.from.x + edge.to.x) / 2, y: (edge.from.y + edge.to.y) / 2 }
        const here = places.find((p) => p.id === id)!
        const there = places.find((p) => p.id === edge.across)!
        expect(Math.abs(apart(mid, here) - apart(mid, there)), `${id} ${edge.across}`).toBeLessThan(0.01)
      }
    }
  })
})
