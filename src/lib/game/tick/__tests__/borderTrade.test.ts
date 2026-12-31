import { describe, expect, it } from 'vitest'
import { enemies, heldAtBorder, neighborsByRoad, tradeFromNeighbors, type Borders } from '../borderTrade'

const road = (a: string, b: string) => ({ locationAId: a, locationBId: b, distance: 1 })
// Vale: v1, v2. Ash: a1. Mere: m1. w is nobody's.
const ownerOf = new Map<string, string | null>([['v1', 'vale'], ['v2', 'vale'], ['a1', 'ash'], ['w', null], ['m1', 'mere']])
const edges = [road('v1', 'a1'), road('a1', 'v2'), road('v2', 'w'), road('w', 'm1')]
const law = (o: Record<string, Borders>) => new Map(Object.entries(o))
const peace = new Set<string>()

describe('border laws and the roads', () => {
  it('finds neighbors over land nobody holds, not through a third party', () => {
    const n = neighborsByRoad(ownerOf, edges)
    expect([...n.get('vale')!].sort()).toEqual(['ash', 'mere'])
    expect([...n.get('mere')!]).toEqual(['vale'])
  })
  it('pays or costs the neighbors, and stops at your own closed border', () => {
    const n = neighborsByRoad(ownerOf, edges)
    expect(tradeFromNeighbors(n, law({ ash: 'CLOSED' }), peace)).toEqual(new Map([['vale', -1]]))
    expect(tradeFromNeighbors(n, law({ ash: 'OPEN', mere: 'OPEN' }), peace).get('vale')).toBe(2)
    expect(tradeFromNeighbors(n, law({ ash: 'CLOSED', vale: 'CLOSED' }), peace).has('vale')).toBe(false)
    expect(tradeFromNeighbors(n, new Map(), peace).size).toBe(0)
  })
  it('counts no trade between enemies', () => {
    const war = enemies([{ participants: [{ factionId: 'vale', side: 'ATTACKER' }, { factionId: 'ash', side: 'DEFENDER' }] }])
    expect(tradeFromNeighbors(neighborsByRoad(ownerOf, edges), law({ ash: 'OPEN' }), war).size).toBe(0)
  })
  it('holds goods at a closed border only when there is no way round', () => {
    const route = { fromLocationId: 'v1', toLocationId: 'v2' }
    expect(heldAtBorder(route, 'vale', ownerOf, law({ ash: 'CLOSED' }), edges)).toBe('ash')
    expect(heldAtBorder(route, 'vale', ownerOf, law({ ash: 'OPEN' }), edges)).toBeNull()
    expect(heldAtBorder(route, 'vale', ownerOf, law({ ash: 'CLOSED' }), [...edges, road('v1', 'w')])).toBeNull()
    expect(heldAtBorder(route, 'vale', ownerOf, law({ ash: 'CLOSED' }), [])).toBeNull()
  })
})
