import { describe, it, expect } from 'vitest'
import { clashes, offerFrom, rewardFrom, type Happening, type Known, type PersonNow, type PowerNow } from '../offers'

const person = (id: string, over: Partial<PersonNow> = {}): PersonNow => ({ id, name: id, locationId: null, factionId: null, factionRole: null, importance: 3, ...over })
const power = (id: string, over: Partial<PowerNow> = {}): PowerNow => ({ id, name: `House ${id}`, resources: 60, leaderCharacterId: null, ...over })
const known = (over: Partial<Known> = {}): Known => ({
  places: new Map([['ford', { id: 'ford', name: 'Fordwick', conditionScore: 30, ownerFactionId: 'ash' }], ['mine', { id: 'mine', name: 'Deepmine', conditionScore: 65, ownerFactionId: 'ash' }]]),
  powers: new Map([['ash', power('ash')], ['thorn', power('thorn')]]),
  people: [person('Lord Ash', { factionId: 'ash', factionRole: 'LEADER' })],
  mourners: new Map(), wars: new Map([['thorn:ash', 'war1']]), hostile: new Set(), ...over,
})
const event = (type: string, targetId: string, over: Partial<Happening> = {}): Happening => ({ id: 'e', type, targetId, relatedIds: [], previousValue: null, newValue: null, importance: 'NORMAL', ...over })
const CUT = event('location.supply', 'ford', { relatedIds: ['mine', 'road1'], newValue: 'CUT' })
const WAR = event('faction.warDeclared', 'thorn', { relatedIds: ['ash'] })

describe('who asks, and for what', () => {
  it('is somebody who lives with it, or else whoever holds the place', () => {
    expect(offerFrom(CUT, known())).toMatchObject({ kind: 'ROAD', targetId: 'road1', name: 'The road from Deepmine', asker: { name: 'Lord Ash' } })
    expect(offerFrom(CUT, known({ people: [person('Hald', { locationId: 'ford' })] }))!.asker).toMatchObject({ kind: 'npc', name: 'Hald' })
    expect(offerFrom(CUT, known({ people: [] }))!.asker).toMatchObject({ kind: 'faction', name: 'House ash' })
  })

  it('covers ruin, flight, war, death and empty stores', () => {
    const fell = event('location_condition.conditionScore', 'ford', { previousValue: '45', newValue: '30' })
    expect(offerFrom(fell, known())!.description).toBe('Fordwick is badly damaged, and its people cannot put it right alone. Lord Ash is asking anybody who will listen.')
    expect(offerFrom({ ...fell, previousValue: '20' }, known())).toBeNull()
    expect(offerFrom(event('location_population.populationFlight', 'ford', { relatedIds: ['mine'] }), known())!.objective).toBe('See the people leaving Fordwick safely to Deepmine')
    expect(offerFrom(WAR, known())).toMatchObject({ kind: 'WAR', targetId: 'war1', name: 'House ash against House thorn' })
    const death = event('npc.isAlive', 'rusk', { newValue: 'deceased' })
    expect(offerFrom(death, known({ mourners: new Map([['rusk', { name: 'Rusk', factionId: 'ash', friends: ['Oda'] }]]), people: [person('Oda')] }))).toMatchObject({ kind: 'DEATH', asker: { name: 'Oda' } })
    expect(offerFrom(event('faction.resources', 'ash', { previousValue: '45', newValue: '12' }), known())).toMatchObject({ kind: 'STORES', name: "House ash's empty stores" })
    expect(offerFrom(event('faction.resources', 'ash', { previousValue: '20', newValue: '12' }), known())).toBeNull()
  })

  it('is nobody the party has not found, leads or has wronged', () => {
    expect(offerFrom(event('npc.isAlive', 'stranger', { newValue: 'deceased' }), known())).toBeNull()
    expect(offerFrom({ ...CUT, relatedIds: ['hidden', 'road1'] }, known())).toBeNull()
    const led = known({ powers: new Map([['ash', power('ash', { leaderCharacterId: 'me' })], ['thorn', power('thorn')]]) })
    expect(offerFrom(WAR, led)).toBeNull()
    expect(offerFrom(WAR, known({ powers: new Map([['ash', power('ash')], ['thorn', power('thorn', { leaderCharacterId: 'me' })]]) }))).toBeNull()
    expect(offerFrom(WAR, known({ hostile: new Set(['ash']) }))).toBeNull()
  })

  it('does not ask twice about the same trouble', () => {
    const ruin = offerFrom(event('location_condition.conditionScore', 'ford', { previousValue: '45', newValue: '30' }), known())!
    expect(clashes(ruin, [{ needKind: 'FLIGHT', needTargetId: 'ford' }])).toBe(true)
    expect(clashes(ruin, [{ needKind: 'RUIN', needTargetId: 'mine' }, { needKind: null, needTargetId: null }])).toBe(false)
  })
})

describe('what they can pay', () => {
  const asker = { kind: 'npc' as const, id: 'a', name: 'Lord Ash', factionId: 'ash' }
  it('comes out of what their people have', () => {
    expect(rewardFrom(asker, known().powers, false)).toEqual({ gold: 180, text: "180 gold, from House ash's stores" })
    expect(rewardFrom(asker, known().powers, true).gold).toBe(300)
    for (const poor of [rewardFrom(asker, new Map([['ash', power('ash', { resources: 10 })]]), true), rewardFrom({ ...asker, factionId: null }, known().powers, true)]) {
      expect(poor).toEqual({ gold: null, text: 'Lord Ash has nothing to pay with, and will owe a favor for it' })
    }
  })
})
