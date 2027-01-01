import { describe, it, expect } from 'vitest'
import { firstNamedIn, asBelieved, fresher, hear, isCommonKnowledge, knowsFromHome, onlyKnown, namedIn, startingWith, type Belief, type Beliefs, type News, type Setter } from '../placeKnowledge'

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
    expect(namedIn('"Ashgates burn," she says, "but King\'s Rest stands. Ur too."', all)).toEqual(['2'])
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

describe('what somebody setting out knows', () => {
  const all = [place('Ford', { region: 'The Vale' }), place('Mill', { region: 'The Vale' }), place('Gate'), place('Barrow', { locationType: 'ruin', ownerFactionId: null, population: null }), place('Melbourne', { world: 'Earth', ownerFactionId: null })]
  const edges = [{ locationAId: 'Barrow', locationBId: 'Ford', distance: 2 }, { locationAId: 'Ford', locationBId: 'Gate', distance: 7 }]
  const seen = (_: object, visited: boolean) => belief({ visited })
  const start = (over: Partial<Setter>, underWay = false) =>
    Object.fromEntries([...startingWith({ originFamiliarity: 'NATIVE', homeland: null, backstory: null, description: null, locationId: 'Gate', ...over }, all, edges, seen, underWay)]
      .map(([id, b]) => [id, b.asOfTurn === null ? 'by name' : b.visited ? 'been there' : 'well']))

  it('a local knows their own country, wherever the story finds them', () => {
    expect(start({ homeland: 'Ford' })).toEqual({ Ford: 'been there', Mill: 'well', Barrow: 'well', Gate: 'by name' })
    expect(start({ homeland: 'the vale' })).toMatchObject({ Ford: 'been there', Mill: 'been there', Gate: 'by name' })
    expect(start({ backstory: 'Born in Ford.' })).toMatchObject({ Ford: 'been there', Barrow: 'well' })
    expect(start({})).toEqual({ Gate: 'well', Ford: 'by name', Mill: 'by name' })
  })
  it('leaves what the party has dug up for them to tell', () => {
    expect(start({ homeland: 'Ford' }, true)).not.toHaveProperty('Barrow')
  })
  it('a newcomer knows names, and an outsider only what is in their past', () => {
    expect(start({ originFamiliarity: 'NEWCOMER' })).toEqual({ Ford: 'by name', Mill: 'by name', Gate: 'by name' })
    expect(start({ originFamiliarity: 'OUTSIDER', homeland: 'Melbourne' })).toEqual({})
    expect(start({ originFamiliarity: 'OUTSIDER', backstory: 'Once sheltered in Mill.' })).toEqual({ Mill: 'been there' })
  })
  it('only somebody from another world knows it', () => {
    expect(all.filter((p) => knowsFromHome('Earth', p)).map((p) => p.id)).toEqual(['Melbourne'])
    for (const home of [null, '']) expect(all.some((p) => knowsFromHome(home, p))).toBe(false)
  })
})

describe('firstNamedIn', () => {
  const places = [{ id: '1', name: 'The Weir' }, { id: '2', name: 'Brine Wharf' }, { id: '3', name: 'Brine' }, { id: '4', name: 'Brine Wharf Steps' }]
  it('is the place the scene opens on, not one mentioned later', () => {
    expect(firstNamedIn('Brine Wharf stinks of fish. Across the Weir, a bell.', places)?.id).toBe('2')
    expect(firstNamedIn('The Brine Wharf Steps are wet.', places)?.id).toBe('4')
    expect(firstNamedIn('Nowhere anyone has heard of.', places)).toBeNull()
  })
})
