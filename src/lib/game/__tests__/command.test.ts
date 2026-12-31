import { describe, it, expect } from 'vitest'
import { mayOffer, momentumFor, wouldTakePeace } from '../command'

describe('peace', () => {
  const able = { military: 60, resources: 60 }
  it('is taken by whoever is losing or worn out, and by nobody who is winning early', () => {
    expect(wouldTakePeace(able, -20, 1)).toBe(true)
    expect(wouldTakePeace(able, 0, 1)).toBe(false)
    expect(wouldTakePeace(able, 0, 6)).toBe(true)
    expect(wouldTakePeace(able, 40, 9)).toBe(false)
    expect(wouldTakePeace({ military: 10, resources: 60 }, 40, 1)).toBe(true)
  })
  it('counts how it is going from the side that asks', () => {
    const war = { momentum: 30, attackerFactionId: 'a' }
    expect([momentumFor(war, 'a'), momentumFor(war, 'b')]).toEqual([30, -30])
  })
  it('can be asked for again only some time after a no', () => {
    const war = { peaceOfferedById: 'a', peaceOfferedTurn: 5, peaceRefused: true }
    expect([mayOffer(war, 'a', 7), mayOffer(war, 'a', 8), mayOffer(war, 'b', 6)]).toEqual([false, true, true])
    expect(mayOffer({ ...war, peaceRefused: false }, 'a', 20)).toBe(false)
  })
})
