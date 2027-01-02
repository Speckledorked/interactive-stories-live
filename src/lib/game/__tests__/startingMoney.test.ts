import { describe, expect, it } from 'vitest'
import { readPurse, startingMoney } from '../startingMoney'

const card = (over: object = {}) => ({ name: 'Dock Hand', description: 'Loads ships.', originFamiliarity: 'NATIVE', startingGear: null, ...over })

describe('what a ready-made character starts with', () => {
  it('goes by what the card says', () => {
    const of = (money: string) => startingMoney(card({ startingGear: { money } }))
    expect(of('none')).toBeLessThan(of('little'))
    expect(of('little')).toBeLessThan(of('enough'))
    expect(of('enough')).toBeLessThan(of('plenty'))
  })

  it('goes by who they are when the card was written before it said', () => {
    const plain = startingMoney(card())
    expect(startingMoney(card({ name: 'Runaway Apprentice' }))).toBeLessThan(plain)
    expect(startingMoney(card({ name: 'Youngest Heir' }))).toBeGreaterThan(plain)
    expect(startingMoney(card({ name: 'Exiled Prince' }))).toBeLessThan(plain)
  })

  it('does not count money from another world', () => {
    expect(startingMoney(card({ name: 'Wealthy Banker', originFamiliarity: 'OUTSIDER' }))).toBeLessThan(startingMoney(card()))
  })

  it('always leaves them something, and ignores a word it does not know', () => {
    expect(startingMoney(card({ startingGear: { money: 'none' } }))).toBeGreaterThan(0)
    expect(readPurse('a king\'s ransom')).toBeUndefined()
    expect(readPurse('toString')).toBeUndefined()
    expect(readPurse(' Plenty ')).toBe('plenty')
  })
})
