import { describe, it, expect } from 'vitest'
import { whatTheyWant, type Trouble } from '../favors'

const calm: Trouble = { levy: false, war: null, home: null, hurt: false, rival: null, poor: false, bitter: false, driven: false }
const war = { ours: 'House Ash', oursId: 'ash', enemy: 'House Thorn', enemyId: 'thorn' }

describe('what a favor is called in for', () => {
  it('nothing, while nothing is wrong', () => {
    expect(whatTheyWant(calm, 'Mira')).toBeNull()
  })

  it('a war before a quarrel', () => {
    const want = whatTheyWant({ ...calm, war, rival: 'Joss' }, 'Mira')!
    expect(want).toMatchObject({ asks: 'stand with House Ash in its war against House Thorn', urgent: true })
    expect(want.causes).toEqual([{ type: ['faction.warDeclared', 'faction.warJoined'], involves: ['ash'] }])
  })

  it('does not name an enemy the table has never heard of', () => {
    expect(whatTheyWant({ ...calm, war: { ...war, enemy: null } }, 'Mira')!.asks).toBe('stand with House Ash in its war')
  })

  it('somebody who has turned on them wants it over with', () => {
    expect(whatTheyWant({ ...calm, bitter: true }, 'Mira')).toMatchObject({ asks: 'settle what is owed now, on their terms', urgent: false })
  })
})
