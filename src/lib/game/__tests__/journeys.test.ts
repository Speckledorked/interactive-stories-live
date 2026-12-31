import { describe, it, expect } from 'vitest'
import { describeJourney, hoursOnTheRoad, roadsFrom, standsAlone } from '../journeys'

const place = (id: string, locationType: string | null, name = id) => ({ id, name, locationType })
const places = [place('town', 'town'), place('inn', 'tavern'), place('upstairs', null), place('fort', 'fortress'), place('mine', 'mine')]
const edges = [
  { locationAId: 'inn', locationBId: 'town', distance: 1 },
  { locationAId: 'inn', locationBId: 'upstairs', distance: 1 },
  { locationAId: 'fort', locationBId: 'town', distance: 2 },
  { locationAId: 'fort', locationBId: 'mine', distance: 1 },
]
const hours = (from: string, to: string) => hoursOnTheRoad([{ from, to }], places, edges, 24)

describe('journeys', () => {
  it('knows a journey from crossing the street', () => {
    expect(places.filter(standsAlone).map((p) => p.id)).toEqual(['town', 'fort', 'mine'])
    expect(hours('inn', 'upstairs')).toBe(0)
    expect(hours('town', 'inn')).toBe(0)
    expect(hours('town', 'town')).toBe(0)
  })

  it('measures from the ground a room stands on, at a hard ride', () => {
    expect(roadsFrom('upstairs', places, edges)).toMatchObject({ at: { id: 'town' } })
    expect(hours('town', 'fort')).toBe(24)
    expect(hours('upstairs', 'mine')).toBe(36)
    expect(hoursOnTheRoad([{ from: 'town', to: 'fort' }, { from: 'town', to: 'mine' }], places, edges, 24)).toBe(36)
  })

  it('asks for nothing where there is no road to measure', () => {
    expect(hoursOnTheRoad([], places, edges, 24)).toBe(0)
    expect(hours('town', 'gone')).toBe(0)
    expect(hoursOnTheRoad([{ from: 'town', to: 'fort' }], places, [], 24)).toBe(0)
  })

  it('says how long in words', () => {
    expect([2, 12, 24, 72].map(describeJourney)).toEqual(['a few hours', 'most of a day', 'about a day', 'about 3 days'])
  })
})
