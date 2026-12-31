import { describe, it, expect } from 'vitest'
import { owesDefense, wouldBetray, wouldCome, wouldSwear } from '../pacts'
import { meansTo, promisedForPrompt } from '../npcPledges'

const temper = (over = {}) => ({ loyalty: 50, ambition: 50, selfPreservation: 50, ...over })

describe('who keeps their word', () => {
  it('only the faithless and ambitious break one for a war', () => {
    expect(wouldBetray(temper(), false)).toBe(false)
    expect(wouldBetray(temper({ loyalty: 20 }), false)).toBe(true)
    expect(wouldBetray(temper({ loyalty: 20, ambition: 30 }), false)).toBe(false)
    expect(wouldBetray(temper({ ambition: 80 }), false)).toBe(false)
    expect(wouldBetray(temper({ ambition: 80 }), true)).toBe(true)
    expect(wouldBetray(temper({ ambition: 80, loyalty: 80 }), true)).toBe(false)
  })

  it('most come when called, but not the frightened or the faithless', () => {
    expect(wouldCome(temper())).toBe(true)
    expect(wouldCome(temper({ selfPreservation: 90 }))).toBe(false)
    expect(wouldCome(temper({ selfPreservation: 90, loyalty: 80 }))).toBe(true)
    expect(wouldCome(temper({ loyalty: 10 }))).toBe(false)
  })

  it('knows who is bound to defend whom', () => {
    const pact = (kind: 'TRUCE' | 'AID' | 'GUARANTEE') => ({ kind, byFactionId: 'a', toFactionId: 'b' })
    expect([owesDefense(pact('AID'), 'a', 'b'), owesDefense(pact('AID'), 'b', 'a')]).toEqual([true, true])
    expect([owesDefense(pact('GUARANTEE'), 'a', 'b'), owesDefense(pact('GUARANTEE'), 'b', 'a')]).toEqual([true, false])
    expect(owesDefense(pact('TRUCE'), 'a', 'b')).toBe(false)
  })
})

describe('who swears what', () => {
  const as = (over = {}) => ({ tie: null, sharedEnemy: false, faithless: false, trusted: false, ...over })
  const [strong, weak] = [{ military: 80, resources: 50 }, { military: 20, resources: 50 }]

  it('will not swear anything with somebody known to break their word', () => {
    expect(wouldSwear('TRUCE', false, weak, strong, as())).toBe(true)
    expect(wouldSwear('TRUCE', false, weak, strong, as({ faithless: true }))).toBe(false)
  })

  it('does not let a beaten enemy off, or fight for a stranger', () => {
    expect(wouldSwear('TRUCE', false, strong, weak, as({ tie: 'RIVAL' }))).toBe(false)
    expect(wouldSwear('AID', false, strong, weak, as())).toBe(false)
    expect(wouldSwear('AID', false, strong, weak, as({ sharedEnemy: true }))).toBe(true)
    expect(wouldSwear('GUARANTEE', true, strong, weak, as())).toBe(false)
    expect(wouldSwear('GUARANTEE', true, strong, weak, as({ trusted: true }))).toBe(true)
    expect(wouldSwear('GUARANTEE', false, weak, strong, as())).toBe(true)
  })
})

describe('a promise to a player', () => {
  it('is kept unless they have turned against them, or never meant much by it', () => {
    expect(meansTo(0, 2, 50)).toBe(true)
    expect(meansTo(-60, 2, 50)).toBe(false)
    expect(meansTo(-60, 3, 60)).toBe(true)
    expect(meansTo(0, 1, 50)).toBe(false)
  })

  it('tells the storyteller what is due and what was broken, for a while', () => {
    const row = (over: object) => ({ description: 'Bring the ledger', weight: 2, status: 'OPEN', dueAtHours: 48, dueSince: null, turnSettled: null, outcome: null, npc: { name: 'Mira', isAlive: true }, ...over }) as any
    expect(promisedForPrompt([row({})], 0, 5)).toEqual(['"Bring the ledger" (by Mira, due in 2 days)'])
    expect(promisedForPrompt([row({ dueSince: 4 })], 60, 5)[0]).toContain('DUE NOW, and they mean to keep it')
    expect(promisedForPrompt([row({ status: 'BROKEN', turnSettled: 4 })], 60, 5)[0]).toContain('BROKEN')
    expect(promisedForPrompt([row({ status: 'BROKEN', turnSettled: 4 })], 60, 20)).toEqual([])
  })
})
