import { describe, it, expect } from 'vitest'
import { peopleAtPlace, recentAtPlace } from '../people'

const kess = { id: 'c1', name: 'Kess', locationId: 'mill' }
const mira = { id: 'c2', name: 'Mira', locationId: 'mill' }
const scout = { id: 'n1', name: 'Harl', locationId: 'mill' }
const hiddenSpot = { id: 'n2', name: 'Sera', locationId: 'keep' }

describe('peopleAtPlace', () => {
  it('always shows your own characters, even when you cannot see the place', () => {
    expect(peopleAtPlace({
      placeId: 'mill', seesPlace: false, ownIds: new Set(['c1']),
      characters: [kess, mira], npcs: [scout],
    })).toEqual({ here: ['Kess'], npcsHere: [] })
  })

  it('shows other party characters and known NPCs only where you can see', () => {
    expect(peopleAtPlace({
      placeId: 'mill', seesPlace: true, ownIds: new Set(['c1']),
      characters: [kess, mira], npcs: [scout, hiddenSpot],
    })).toEqual({ here: ['Kess', 'Mira'], npcsHere: ['Harl'] })
  })

  it('does not put an NPC at a place they are not standing', () => {
    expect(peopleAtPlace({
      placeId: 'mill', seesPlace: true, ownIds: new Set(),
      characters: [], npcs: [hiddenSpot],
    }).npcsHere).toEqual([])
  })
})

describe('recentAtPlace', () => {
  const events = [
    { originLocationId: 'mill', text: 'The mill changed hands.' },
    { originLocationId: 'keep', text: 'The keep is quieter.' },
    { originLocationId: 'mill', text: 'The mill changed hands.' },
    { originLocationId: 'mill', text: 'A fight broke out at the mill.' },
    { originLocationId: 'mill', text: 'The mill is thriving.' },
    { originLocationId: 'mill', text: 'Too much to list.' },
  ]

  it('keeps the newest unique lines for that place, and no others', () => {
    expect(recentAtPlace('mill', events)).toEqual([
      'The mill changed hands.',
      'A fight broke out at the mill.',
      'The mill is thriving.',
    ])
  })
})
