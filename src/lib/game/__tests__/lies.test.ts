import { describe, it, expect } from 'vitest'
import { describeLie, findLie } from '../lies'
import { contradicts } from '../tick/lieTick'

describe('describeLie', () => {
  it('tells the storyteller what is so, why, and who has been fooled', () => {
    const lie = {
      id: 'clxaaaaaef34gh', claim: 'I was in the chapel.', truth: 'They opened the gate.', motive: 'To save themselves.',
      caughtTurn: null, caughtHow: null, liar: { name: 'Rusk', isDiscovered: true }, secret: { id: 'clxaaaaab12cd' },
      hearers: [
        { seenThrough: false, how: null, character: { name: 'Kess' }, npc: null },
        { seenThrough: true, how: 'The chapel was locked', character: null, npc: { name: 'Mira', isAlive: true } },
        { seenThrough: false, how: null, character: null, npc: { name: 'Oren', isAlive: false } },
      ],
    } as any
    expect(describeLie(lie)).toBe(
      '[ef34gh] Rusk says: "I was in the chapel." The truth: They opened the gate. Why: To save themselves. It covers secret ab12cd.' +
      ' Have heard it and do not know better: Kess. Have seen through it: Mira (The chapel was locked).'
    )
    expect(describeLie({ ...lie, caughtTurn: 3, caughtHow: 'Mira spoke up' })).toContain('THIS LIE IS OUT (Mira spoke up).')
  })
})

describe('findLie', () => {
  const lies = [{ id: 'clxaaaaaef34gh', claim: 'I was in the chapel all night' }]
  it('goes by the short id or the wording, and never guesses', () => {
    expect(findLie(lies, { id: 'ef34gh' })).toBe(lies[0])
    expect(findLie(lies, { claim: 'Says he was in the chapel that night' })).toBe(lies[0])
    expect(findLie(lies, { claim: 'The ford is safe' })).toBeNull()
  })
})

describe('contradicts', () => {
  it('only news that points the other way gives a lie away', () => {
    expect(contradicts('FACTION_WEAK', 70)).toBe(true)
    expect(contradicts('FACTION_WEAK', 20)).toBe(false)
    expect(contradicts('FACTION_STRONG', 20)).toBe(true)
    expect(contradicts('FACTION_STRONG', 70)).toBe(false)
    expect(contradicts('SLANDER', 70)).toBe(false)
  })
})
