import { describe, it, expect } from 'vitest'
import { asBelieved, fresher, hear, isCommonKnowledge, onlyKnown, placesNamedIn, type Belief, type Beliefs, type News } from '../placeKnowledge'

const place = (id: string, over: object = {}) => ({ id, name: id, locationType: 'town', isDiscovered: true, conditionScore: 60, population: 400, ownerFactionId: 'ash' as string | null, isContested: false, ...over })
const belief = (over: Partial<Belief> = {}): Belief => ({ asOfTurn: 5, visited: false, conditionScore: 60, population: 400, ownerFactionId: 'vale', isContested: false, shutRoutes: [], ...over })
const news = (event: Partial<News['event']>, over: Partial<News> = {}): News => ({
  characterId: 'c', distorted: false, distortionFlavor: null,
  event: { turnNumber: 9, type: 'location_condition.conditionScore', targetId: 'ford', newValue: '12', relatedIds: [], originLocationId: null, ...event }, ...over,
})
const places = new Map([place('ford'), place('gate')].map((p) => [p.id, p]))

describe('what a character knows of places', () => {
  it('takes in news of a place, and only when it is newer', () => {
    const known: Beliefs = new Map([['ford', belief()]])
    hear(known, news({ turnNumber: 4, newValue: '90' }), places)
    expect(known.get('ford')).toEqual(belief())
    hear(known, news({}), places)
    expect(known.get('ford')).toEqual(belief({ asOfTurn: 9, conditionScore: 12 }))
  })

  it('believes a story that grew in the telling', () => {
    const known: Beliefs = new Map()
    hear(known, news({ newValue: '40' }, { distorted: true, distortionFlavor: 'EXAGGERATED' }), places)
    expect(known.get('ford')).toMatchObject({ conditionScore: 20, ownerFactionId: null })
  })

  it('learns who holds a place from news of the fighting, and only the name of where other news came from', () => {
    const known: Beliefs = new Map([['ford', belief()]])
    hear(known, news({ type: 'faction.warResolved', targetId: 'ash', newValue: 'ATTACKER_VICTORY', relatedIds: ['vale', 'ford'], originLocationId: 'gate' }), places)
    expect(known.get('ford')).toMatchObject({ ownerFactionId: 'ash', conditionScore: 60, asOfTurn: 9 })
    expect(known.get('gate')).toMatchObject({ asOfTurn: null, conditionScore: null })
  })

  it('keeps the fresher of two accounts, and remembers having been there', () => {
    expect(fresher(belief({ visited: true }), belief({ asOfTurn: 7, conditionScore: 3 }))).toMatchObject({ asOfTurn: 7, conditionScore: 3, visited: true })
    expect(fresher(belief(), belief({ asOfTurn: null, conditionScore: null }))).toMatchObject({ asOfTurn: 5, conditionScore: 60 })
  })

  it('knows a name said aloud from one that is only part of a word', () => {
    const all = [{ id: '1', name: 'Ashgate' }, { id: '2', name: "King's Rest" }, { id: '3', name: 'Ur' }]
    expect(placesNamedIn('"Ashgates burn," she says, "but King\'s Rest stands. Ur too."', all)).toEqual(['2'])
  })

  it('takes a held town for common knowledge, and a ruin the party found for theirs', () => {
    expect(isCommonKnowledge(place('a'))).toBe(true)
    for (const over of [{ isDiscovered: false }, { locationType: 'tavern' }, { ownerFactionId: null, population: null }]) expect(isCommonKnowledge(place('a', over))).toBe(false)
  })

  it('shows a place as believed, and everything to whoever may see everything', () => {
    const known: Beliefs = new Map([['ford', belief({ conditionScore: null })]])
    expect(asBelieved(place('ford', { conditionScore: 2 }), known)).toMatchObject({ conditionScore: 60, ownerFactionId: 'vale' })
    expect(asBelieved(place('ford', { conditionScore: 2 }), null).conditionScore).toBe(2)
    expect(onlyKnown(null)).toEqual({})
    expect(onlyKnown(known)).toEqual({ id: { in: ['ford'] } })
  })
})
