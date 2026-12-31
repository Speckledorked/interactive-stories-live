import { describe, it, expect } from 'vitest'
import { AWAY_SHARE, fallBack, fieldStrength, fight, holdTheRoad, hostileGround, march, meeting, seatOf, sideStrength, type Position } from '../armies'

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

describe('meeting', () => {
  const on = (locationId: string, nextLocationId: string, roadLeft: number, roadLength: number): Position => ({ locationId, nextLocationId, roadLeft, roadLength })
  const m = (before: Position, after: Position) => ({ before, after })

  it('happens when two cross on one road, whichever way it is counted', () => {
    const east = m(on('a', 'b', 2, 4), on('a', 'b', 1, 4)), west = m(on('b', 'a', 2, 4), on('b', 'a', 1, 4))
    expect(meeting(east, west)).toBeNull()
    expect(meeting(m(on('a', 'b', 3, 4), on('a', 'b', 2, 4)), west)).toEqual({ between: ['a', 'b'] })
    expect(meeting(west, m(on('a', 'b', 3, 4), on('a', 'b', 2, 4)))).toEqual({ between: ['a', 'b'] })
    expect(meeting(m(at('a'), at('b')), m(at('b'), at('a')))).toEqual({ between: ['a', 'b'] })
    expect(meeting(m(at('a'), at('b')), m(at('b'), at('c')))).toBeNull()
  })
  it('happens where one arrives and the other is, once', () => {
    const waiting = m(at('b'), at('b'))
    expect(meeting(m(on('a', 'b', 1, 3), at('b')), waiting)).toEqual({ at: 'b' })
    expect(meeting(m(on('a', 'b', 1, 3), at('b')), m(on('c', 'b', 1, 2), at('b')))).toEqual({ at: 'b' })
    expect(meeting(waiting, waiting)).toBeNull()
    expect(meeting(m(on('a', 'b', 2, 3), on('a', 'b', 1, 3)), waiting)).toBeNull()
  })

  const edges = [road('a', 'b', 3), road('b', 'c', 2)]
  it('sends the beaten back the way they came', () => {
    const between = { between: ['a', 'b'] as [string, string] }
    expect(fallBack(m(on('a', 'b', 2, 3), on('a', 'b', 1, 3)), between, null, edges)).toEqual(on('b', 'a', 1, 3))
    expect(fallBack(m(at('a'), at('b')), between, null, edges)).toEqual(at('a'))
    expect(fallBack(m(on('a', 'b', 1, 3), at('b')), { at: 'b' }, 'c', edges)).toEqual(on('b', 'a', 3, 3))
    expect(fallBack(m(at('b'), at('b')), { at: 'b' }, 'c', edges)).toEqual(on('b', 'c', 2, 2))
    expect(fallBack(m(at('b'), at('b')), { at: 'b' }, 'b', edges)).toEqual(at('b'))
  })
  it('keeps the winner of a fight on the road short of the end of it', () => {
    expect(holdTheRoad(m(on('a', 'b', 1, 3), at('b')))).toEqual(on('a', 'b', 1, 3))
    expect(holdTheRoad(m(at('a'), at('b')))).toEqual(on('a', 'b', 1, 1))
    expect(holdTheRoad(m(at('a'), on('a', 'b', 2, 3)))).toEqual(on('a', 'b', 2, 3))
  })
})

describe('fight', () => {
  const f = (factionId: string, military: number, cover = 1) => ({ factionId, military, cover })
  it('goes to the stronger, comes out the same however it is put, and is closer on good ground', () => {
    for (let i = 0; i < 40; i++) {
      expect(fight(f('a', 80), f('b', 50), `s${i}`)).toMatchObject({ won: 'a', lost: 'b' })
      expect(fight(f('a', 60), f('b', 60), `s${i}`)).toEqual(fight(f('b', 60), f('a', 60), `s${i}`))
      expect(fight(f('a', 60), f('b', 60, 1.35), `s${i}`).won).toBe('b')
    }
  })
})

it('gives the ground to whoever holds it, and nothing to the other side or on open ground', () => {
  const side = [{ id: 'x', military: 60 }, { id: 'y', military: 20 }]
  expect(sideStrength(side, { terrain: 'mountains', ownerFactionId: 'y' })).toBe(108)
  expect(sideStrength(side, { terrain: 'mountains', ownerFactionId: 'z' })).toBe(80)
  expect(sideStrength(side, { terrain: null, ownerFactionId: 'y' })).toBe(80)
  expect(sideStrength(side, null)).toBe(80)
})

it('tells whose ground an army is on', () => {
  const war = { participants: [{ factionId: 'a', side: 'ATTACKER' }, { factionId: 'b', side: 'ATTACKER' }, { factionId: 'c', side: 'DEFENDER' }] }
  expect(['a', 'b', 'c', 'd', null].map((id) => hostileGround('a', id, war))).toEqual(['OWN', 'FRIENDLY', 'ENEMY', 'STRANGERS', 'STRANGERS'])
})
