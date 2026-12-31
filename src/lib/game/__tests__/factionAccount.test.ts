import { describe, it, expect } from 'vitest'
import { writeAccount } from '../factionAccount'
import type { RuleSheet } from '../rule'
import type { WarRoom } from '../command'

const sheet: RuleSheet = {
  faction: { id: 'f', name: 'House Vale', goal: 'CONSOLIDATE' }, laws: ['HEAVY_DUES', 'CALL_TO_ARMS'],
  people: [{ name: 'Rusk', camp: 'SWORDS', mood: 'Disloyal' }, { name: 'Oda', camp: 'SWORDS', mood: 'Restless' }, { name: 'Marta', camp: 'COMMONS', mood: 'Steady' }],
  matter: { who: 'Rusk', says: 'means to lead House Vale instead of you.', sides: { withYou: [], withThem: ['Oda'], undecided: ['Marta'] } },
  past: [{ text: 'Marta asked for an end to heavy dues', outcome: 'Refused' }],
}
const war: WarRoom = { name: 'War for Gate', against: ['Ash', 'Elm'], beside: ['Oak'], standing: 'It is going your way.', army: 'Your army is at Ford.', orders: 'Ford', yours: true, offer: 'THEIRS' }
const text = (...args: Parameters<typeof writeAccount>) => writeAccount(...args).parts.flatMap((p) => p.lines).join('\n')

describe('writeAccount', () => {
  it('says how things stand, and what each side of the house would want', () => {
    const said = text(sheet, war, true)
    for (const line of [
      'House Vale is mending what is fraying inside. It lives under heavy dues and a call to arms.',
      'Nobody has said they would stand with you. Oda would stand with them. Marta will not say.',
      'This is the war for Gate. You are fighting Ash and Elm, with Oak beside you. It is going your way.',
      'Its orders are to hold Ford', 'They are offering you peace',
      'Rusk (disloyal) and Oda (restless) want strength of arms. They would welcome martial law.',
      'Marta (steady) wants an easier life for ordinary people. They hate living under heavy dues and a call to arms. They would welcome light dues or an open council.',
      'Marta asked for an end to heavy dues. Refused.', 'Give your orders in a scene',
    ]) expect(said).toContain(line)
  })
  it('leaves out what there is none of, and tells an admin nothing about giving orders', () => {
    const quiet = writeAccount({ ...sheet, laws: [], people: [], matter: null, past: [] }, null, false)
    expect(quiet.parts.map((p) => p.heading)).toEqual([null, 'War', 'Your people'])
    expect(quiet.parts[0].lines).toEqual(['House Vale is mending what is fraying inside. You have laid down no laws.'])
  })
  it('knows somebody else\'s war from its own', () => {
    expect(text(sheet, { ...war, name: 'Ash vs. Elm', yours: false, orders: null, offer: null }, true)).toContain('It is not your war.')
  })
})
