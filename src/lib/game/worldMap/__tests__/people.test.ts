import { describe, it, expect } from 'vitest'
import { lastKnownAtPlace, peopleAtPlace, recentAtPlace } from '../people'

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

describe('lastKnownAtPlace', () => {
  const sightings = [
    { name: 'Harl', locationId: 'mill', how: 'SEEN', turnNumber: 3, distorted: false },
    { name: 'Sera', locationId: 'keep', how: 'HEARD', turnNumber: 2, distorted: true },
  ]
  const when = (turn: number, now: number) => (now - turn <= 2 ? 'recently' : 'a while ago')

  it('shows last known only where they cannot see for themselves', () => {
    expect(lastKnownAtPlace({
      placeId: 'mill', seesPlace: true, knownPlaces: new Set(['mill', 'keep']),
      sightings, now: 4, when,
    })).toEqual([])
    expect(lastKnownAtPlace({
      placeId: 'mill', seesPlace: false, knownPlaces: new Set(['mill']),
      sightings, now: 4, when,
    })).toEqual([{ name: 'Harl', how: 'seen', when: 'recently', uncertain: false }])
  })

  it('does not put someone at a place this character has not heard of', () => {
    expect(lastKnownAtPlace({
      placeId: 'keep', seesPlace: false, knownPlaces: new Set(['mill']),
      sightings, now: 4, when,
    })).toEqual([])
  })

  it('keeps a garbled account, marked as unclear', () => {
    expect(lastKnownAtPlace({
      placeId: 'keep', seesPlace: false, knownPlaces: new Set(['keep']),
      sightings, now: 8, when,
    })).toEqual([{ name: 'Sera', how: 'heard', when: 'a while ago', uncertain: true }])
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
