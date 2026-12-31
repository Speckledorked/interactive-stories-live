import { describe, it, expect } from 'vitest'
import { AWAY_SHARE, fieldStrength, march, seatOf, type Position } from '../armies'

const road = (a: string, b: string, distance: number) => ({ locationAId: a, locationBId: b, distance })
const at = (locationId: string, over: Partial<Position> = {}): Position => ({ locationId, nextLocationId: null, roadLeft: 0, roadLength: 0, ...over })
const clear = new Set<string>()

describe('march', () => {
  const edges = [road('a', 'b', 2), road('b', 'c', 1)]

  it('covers one stretch of road a turn, along the shortest way', () => {
    const seen: Position[] = []
    let army = at('a')
    for (let i = 0; i < 4; i++) seen.push((army = march(army, 'c', edges, clear)))
    expect(seen).toEqual([at('a', { nextLocationId: 'b', roadLeft: 1, roadLength: 2 }), at('b'), at('c'), at('c')])
  })

  it('is held by a storm at either end, and loses nothing by it', () => {
    const halfway = at('a', { nextLocationId: 'b', roadLeft: 1, roadLength: 2 })
    expect(march(halfway, 'c', edges, new Set(['b']))).toEqual(halfway)
    expect(march(halfway, 'c', edges, new Set(['c']))).toEqual(at('b'))
  })

  it('finishes the road it is on before it turns round', () => {
    expect(march(at('b', { nextLocationId: 'c', roadLeft: 1, roadLength: 1 }), 'a', edges, clear)).toEqual(at('c'))
  })

  it('still gets there when no road is known', () => {
    let army = at('a')
    for (let i = 0; i < 3; i++) army = march(army, 'z', edges, clear)
    expect(army).toEqual(at('z'))
  })
})

describe('seatOf', () => {
  const places = [
    { id: 'small', ownerFactionId: 'f', population: 10 }, { id: 'big', ownerFactionId: 'f', population: 900 },
    { id: 'other', ownerFactionId: 'g', population: 5000 },
  ]
  it('is where the leader is when they hold it, and the biggest place they hold when they do not', () => {
    expect(seatOf('f', places, 'small')).toBe('small')
    expect(seatOf('f', places, 'other')).toBe('big')
    expect(seatOf('landless', places, 'other')).toBe('other')
    expect(seatOf('landless', places, null)).toBeNull()
  })
})

it('an army that has not arrived is worth part of its strength, and no army at all changes nothing', () => {
  expect(fieldStrength({ military: 80 })).toBe(80)
  expect(fieldStrength({ military: 80, army: null })).toBe(80)
  expect(fieldStrength({ military: 80, army: { turnArrived: 0 } })).toBe(80)
  expect(fieldStrength({ military: 80, army: { turnArrived: null } })).toBe(80 * AWAY_SHARE)
})
