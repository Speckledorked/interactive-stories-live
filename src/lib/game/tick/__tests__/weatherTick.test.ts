import { describe, it, expect } from 'vitest'

import { isSevereWeather, hasSky } from '../weatherTick'

describe('isSevereWeather — severity bar at 3', () => {
  it('STORM at severity 3 is severe', () => {
    expect(isSevereWeather('STORM', 3)).toBe(true)
  })

  it('STORM at severity 2 is not severe — both sides of the threshold', () => {
    expect(isSevereWeather('STORM', 2)).toBe(false)
  })

  it('SNOW at severity 3 is severe; at 2 it is not', () => {
    expect(isSevereWeather('SNOW', 3)).toBe(true)
    expect(isSevereWeather('SNOW', 2)).toBe(false)
  })

  it('a non-severe condition is never severe, even at max severity', () => {
    expect(isSevereWeather('RAIN', 5)).toBe(false)
    expect(isSevereWeather('CLEAR', 3)).toBe(false)
    expect(isSevereWeather('FOG', 5)).toBe(false)
  })
})

describe('hasSky — weather only where there is a sky', () => {
  // Every name below is a real row from the production Location table.
  const loc = (name: string, locationType: string | null) => ({ name, locationType })

  it('gives weather to places out of doors', () => {
    for (const l of [
      loc('The Alai Mountains', 'wilderness'),
      loc('The Silver Ward', 'district'),
      loc('Greenstone', 'city'),
      loc('Southfall Roads', 'road'),
      loc('Ashmarked Waystation', 'ruin'),
      loc('Outside of greenstone.', null),
    ]) {
      expect(hasSky(l)).toBe(true)
    }
  })

  it('withholds it from enclosed places', () => {
    // The first of these produced "Travellers are warning each other away
    // from Greenstone Adventurers' Guild Hall and Astral Survey Office
    // Annex Briefing Room" in the player-facing rumor feed.
    for (const l of [
      loc('Astral Survey Office Annex Briefing Room', 'building'),
      loc('Annex reading room', 'building'),
      loc('Tol Athian, east dormitory stair landing', 'building'),
      loc('Church Quarter Chapel', 'building'),
      loc('Roe House Archive', 'building'),
      loc('Tol Athian, sealed lower holding rooms', 'holding area'),
    ]) {
      expect(hasSky(l)).toBe(false)
    }
  })

  it('matches whole words, so an outdoor name containing one is not caught', () => {
    // "inn" must not match "Inner", nor "hall" match "Hallowmere".
    expect(hasSky(loc('The Inner Reach', 'wilderness'))).toBe(true)
    expect(hasSky(loc('Hallowmere Fens', 'wilderness'))).toBe(true)
  })
})
