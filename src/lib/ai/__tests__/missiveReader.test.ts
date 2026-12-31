import { describe, it, expect } from 'vitest'
import { letterPrompt, parseLetter } from '../missiveReader'

const people = [{ name: 'Old Marta', about: 'steady' }]

describe('parseLetter', () => {
  it('keeps the orders that make sense and drops the rest', () => {
    expect(parseLetter({
      orders: { law_changes: [{ law: 'LIGHT_DUES', change: 'ENACT' }], goal: 'WIN', matter_answer: null, war_order: { action: 'SEEK_PEACE', agreed: true }, new_leader: 'Rusk' },
      reader: 'old marta', answer: ' It is done. ',
    }, { people })).toEqual({
      orders: { law_changes: [{ law: 'LIGHT_DUES', change: 'ENACT' }], war_order: { action: 'SEEK_PEACE' } }, reader: 'Old Marta', answer: 'It is done.',
    })
  })
  it('is nobody\'s answer without one, and no invented person\'s', () => {
    expect(parseLetter({ orders: {} }, { people })).toBeNull()
    expect(parseLetter(null, { people })).toBeNull()
    expect(parseLetter({ reader: 'Lord Nobody', answer: 'Yes.' }, { people })).toEqual({ orders: {}, reader: null, answer: 'Yes.' })
  })
})

describe('letterPrompt', () => {
  it('lets what was said in person stand over the letter', () => {
    const said = letterPrompt({
      faction: 'Vale', leader: 'Arden', text: 'Shut the borders.', laws: [], matter: null, war: null, pacts: [], cannot: ['bring back light dues yet'],
      since: ['Vale opened its borders'], people, places: ['Ford'], factions: ['Ash'],
    })
    expect(said).toMatch(/Ordered in person since[^]*Vale opened its borders[^]*<letter>\nShut the borders\.\n<\/letter>/)
    expect(said).toMatch(/leader cannot:\n- bring back light dues yet/)
  })
})
