import { describe, expect, it } from 'vitest'
import { freeCharacters, groupsByPlace, inWords, stillToAct, whereEverybodyIs, type PartyMember } from '../party'

const who = (id: string, over: Partial<PartyMember> = {}): PartyMember => ({ id, name: id, userId: `u-${id}`, isAlive: true, ...over })
const scoped = (...characterIds: string[]) => ({ participants: { scoped: true, characterIds } })

describe('who is free for a new scene', () => {
  const party = [who('Ash'), who('Bo'), who('Cy', { isAlive: false })]
  it('is every living character not in a scene of their own', () => {
    expect(freeCharacters(party, []).map((c) => c.id)).toEqual(['Ash', 'Bo'])
    expect(freeCharacters(party, [scoped('Ash')]).map((c) => c.id)).toEqual(['Bo'])
  })
  it('is nobody while an open scene runs, whether or not anyone has acted in it', () => {
    expect(freeCharacters(party, [{ participants: null }])).toEqual([])
    expect(freeCharacters(party, [{ participants: { characterIds: ['Ash'] } }])).toEqual([])
  })
})

describe('where the party is', () => {
  it('goes by the place, not its wording, and leaves out anyone whose whereabouts are unknown', () => {
    const groups = groupsByPlace([
      who('Ash', { currentLocation: 'the Docks', locationId: 'docks' }),
      who('Bo', { currentLocation: 'The Docks District', locationId: 'docks' }),
      who('Cy', { currentLocation: 'Mill' }), who('Di', { currentLocation: ' ' }),
    ])
    expect(groups.map((g) => g.characters.map((c) => c.id))).toEqual([['Ash', 'Bo'], ['Cy']])
  })
  it('never names a place the viewer does not know', () => {
    const groups = groupsByPlace([
      who('Ash', { currentLocation: 'Inn', locationId: 'inn' }),
      who('Bo', { currentLocation: 'Hidden Vault', locationId: 'vault' }),
      who('Cy', { currentLocation: 'old name', locationId: 'mill' }),
    ])
    expect(whereEverybodyIs(groups, [{ id: 'mill', name: 'The Mill' }], 'u-Ash'))
      .toBe('Ash is at Inn. Bo is somewhere else. Cy is at The Mill.')
  })
  it('lists names as a person would', () => {
    expect([inWords([]), inWords(['A']), inWords(['A', 'B']), inWords(['A', 'B', 'C'])]).toEqual(['', 'A', 'A and B', 'A, B and C'])
  })
})

describe('who a scene waits on', () => {
  const party = [who('Ash'), who('Bo'), who('Cy', { harm: 6 }), who('Di', { isAlive: false })]
  const acted = (id: string, exchangeNumber = 0) => ({ userId: `u-${id}`, exchangeNumber })
  it('is everyone able to act in an open scene, until they have', () => {
    expect(stillToAct({}, party).map((c) => c.id)).toEqual(['Ash', 'Bo'])
    expect(stillToAct({ playerActions: [acted('Ash')] }, party).map((c) => c.id)).toEqual(['Bo'])
    expect(stillToAct({ playerActions: [acted('Ash'), acted('Bo')] }, party)).toEqual([])
  })
  it('does not count an earlier exchange', () => {
    expect(stillToAct({ currentExchange: 1, playerActions: [acted('Ash'), acted('Bo', 1)] }, party).map((c) => c.id)).toEqual(['Ash'])
  })
  it('leaves out anyone in a scene of their own', () => {
    const open = {}
    expect(stillToAct(open, party, [open, scoped('Bo')]).map((c) => c.id)).toEqual(['Ash'])
  })
  it('is only its own people in a scene made for some', () => {
    expect(stillToAct(scoped('Bo'), party).map((c) => c.id)).toEqual(['Bo'])
  })
})
