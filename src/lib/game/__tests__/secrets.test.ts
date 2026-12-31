import { describe, it, expect } from 'vitest'
import { describeSecret, findSecret, sameness } from '../secrets'
import { whatTheyDo } from '../tick/secretTick'

describe('findSecret', () => {
  const secrets = [
    { id: 'clxaaaaab12cd', content: 'Sold the gate codes to the raiders' },
    { id: 'clxaaaaaef34gh', content: 'Is the last heir of the drowned king' },
  ]
  it('goes by the short id, then by wording, and never guesses', () => {
    expect(findSecret(secrets, { id: 'ef34gh' })).toBe(secrets[1])
    expect(findSecret(secrets, { secret: 'He sold gate codes to raiders for coin' })).toBe(secrets[0])
    expect(findSecret(secrets, { secret: 'She poisoned the well' })).toBeNull()
    expect(findSecret(secrets, {})).toBeNull()
  })
  it('scores sameness by shared words', () => {
    expect(sameness('', 'anything at all')).toBe(0)
    expect(sameness('sold gate codes', 'sold gate codes')).toBe(1)
  })
})

describe('describeSecret', () => {
  const secret = (o: object) => ({
    id: 'clxaaaaab12cd', content: 'Sold the gate codes.', trueIdentity: null, weight: 3, exposedTurn: null, exposedHow: null,
    npc: { name: 'Rusk', isDiscovered: true }, character: null, faction: null,
    knowers: [
      { suspects: false, how: null, character: null, npc: { name: 'Rusk', isAlive: true, isDiscovered: true } },
      { suspects: false, how: null, character: null, npc: { name: 'Mira', isAlive: false, isDiscovered: true } },
      { suspects: false, how: null, character: null, npc: { name: 'Oren', isAlive: true, isDiscovered: false } },
      { suspects: true, how: 'Found raider coin', character: { name: 'Kess' }, npc: null },
    ],
    leverage: [],
    ...o,
  }) as any
  it('says exactly who knows, leaving out the dead', () => {
    expect(describeSecret(secret({}))).toBe(
      '[ab12cd] About Rusk, ruinous: Sold the gate codes. Known only to: Rusk, Oren (the party has not met them). Suspected by: Kess (Found raider coin).'
    )
  })
  it('says so once it is out', () => {
    expect(describeSecret(secret({ exposedTurn: 4, exposedHow: 'Mira let it out.' }))).toContain('THIS IS OUT (Mira let it out.). Have heard so far: Rusk')
  })
})

describe('whatTheyDo', () => {
  const chance = (...args: [Parameters<typeof whatTheyDo>[0], number]) =>
    Array.from({ length: 100 }, (_, roll) => whatTheyDo(args[0], args[1], roll)).filter((d) => d !== 'keep').length
  it('makes a friend the safest keeper and an enemy the worst', () => {
    expect(chance('loyal', 1)).toBeLessThan(chance('indifferent', 1))
    expect(chance('indifferent', 1)).toBeLessThan(chance('hostile', 1))
    expect(chance('indifferent', 3)).toBeLessThan(chance('indifferent', 1))
    expect(whatTheyDo('hostile', 3, 0)).toBe('expose')
    expect(whatTheyDo('loyal', 3, 0)).toBe('confide')
  })
})
