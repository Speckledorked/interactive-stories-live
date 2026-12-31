import { describe, it, expect } from 'vitest'
import { readGeography } from '../worldGeography'

const request = {
  places: [{ name: 'Valehold', description: null, type: null, x: null, y: null }],
  pages: [{ title: 'High Pass', content: 'A pass north of Valehold.' }], factions: ['House Vale'], more: 1,
}

describe('readGeography', () => {
  it('keeps what holds up and drops what does not', () => {
    const read = readGeography({
      places: [
        { name: 'valehold', x: 140, y: 50, terrain: 'lava', landmass: 'Weald', directions: [{ is: 'north', of: 'Nowhere' }, { is: 'up', of: 'High Pass' }] },
        { name: 'High pass', x: 40, y: 10, terrain: 'mountains', description: 'A pass.', location_type: 'landmark', owner_faction_name: 'house vale', directions: [{ is: 'north', of: 'Valehold' }] },
        { name: 'Made Up Town', x: 1, y: 1, description: 'Not in the lore.' },
        null,
      ],
      seas: [{ name: 'The Narrow Sea', x: 60, y: 40 }, { name: 'Nowhere Sea' }],
    }, request)!
    expect(read.places).toEqual([{ name: 'Valehold', x: 100, y: 50, world: null, landmass: 'Weald', region: null, terrain: null, bearings: [] }])
    expect(read.added).toEqual([{
      name: 'High Pass', x: 40, y: 10, world: null, landmass: null, region: null, terrain: 'mountains', bearings: [{ is: 'north', of: 'Valehold' }],
      description: 'A pass.', type: 'landmark', owner: 'House Vale',
    }])
    expect(read.seas).toEqual([{ name: 'The Narrow Sea', x: 60, y: 40 }])
  })

  it('sets places on another world apart, by the name that world already has', () => {
    const places = ['Valehold', 'Mill', 'Fen', 'Perth'].map((name) => ({ name, description: null, type: null, x: null, y: null }))
    const raw = (...worlds: Array<string | undefined>) => ({ places: places.map((p, i) => ({ name: p.name, x: 1, y: 1, world: worlds[i] })) })
    const ask = { ...request, places, title: 'The Vale', worlds: ['Earth'] }
    expect(readGeography(raw(undefined, 'the vale', undefined, 'earth'), ask)!.places.map((p) => p.world)).toEqual([null, null, null, 'Earth'])
    expect(readGeography(raw(undefined, 'Weald'), { ...ask, ownName: 'Weald' })!.places.every((p) => p.world === null)).toBe(true)
    // Nearly everything on "another" world means that is this one.
    expect(readGeography(raw('Weald', 'Weald', 'Weald'), ask)!.places.every((p) => p.world === null)).toBe(true)
  })

  it('adds no more than it was asked to, and is null for nonsense', () => {
    expect(readGeography({ places: [{ name: 'High Pass', description: 'x' }] }, { ...request, more: 0 })).toBeNull()
    expect(readGeography({}, request)).toBeNull()
    expect(readGeography(null, request)).toBeNull()
  })
})
