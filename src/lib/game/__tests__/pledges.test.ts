import { describe, it, expect } from 'vitest'
import { describePledges, feelingAbout, findPledge } from '../pledges'
import { namedIn } from '../pledgeNews'
import { parsePledgeVerdicts } from '@/lib/ai/pledgeReview'

const p = (description: string, toName: string | null = null) => ({ description, toName })

describe('findPledge', () => {
  const boat = p('Return the borrowed boat', 'Old Marta')
  const brother = p('Bring her brother home alive', 'Mira')
  const vigil = p('Never draw steel in the chapel')
  const all = [boat, brother, vigil]

  it('matches a promise however it comes back worded', () => {
    expect(findPledge(all, 'bring her brother home alive')).toBe(brother)
    expect(findPledge(all, 'the borrowed boat')).toBe(boat)
    expect(findPledge(all, 'Got the brother home, alive')).toBe(brother)
  })

  it('takes the only promise to that person when the words are no help', () => {
    expect(findPledge(all, 'did as they asked', 'mira')).toBe(brother)
  })

  it('settles nothing when it cannot tell', () => {
    expect(findPledge(all, 'did as they asked')).toBeNull()
    expect(findPledge(all, '')).toBeNull()
    expect(findPledge([p('Guard the east gate', 'Vale'), p('Pay the toll', 'Vale')], 'it is done', 'Vale')).toBeNull()
  })
})

describe('feelingAbout', () => {
  it('weighs a broken word more than a kept one, and an oath most', () => {
    const cost = (weight: number) => Math.abs(feelingAbout(weight, 'BROKEN')!.trust)
    expect(cost(2)).toBeGreaterThan(feelingAbout(2, 'KEPT')!.trust)
    expect(cost(3)).toBeGreaterThan(cost(2))
    expect(cost(2)).toBeGreaterThan(cost(1))
    expect(feelingAbout(3, 'RELEASED')).toBeNull()
  })

  it('minds one that could not be kept far less, unless that was their doing', () => {
    expect(Math.abs(feelingAbout(2, 'FAILED')!.trust)).toBeLessThan(Math.abs(feelingAbout(2, 'BROKEN')!.trust))
    expect(feelingAbout(2, 'FAILED', true)).toEqual(feelingAbout(2, 'BROKEN'))
  })
})

describe('describePledges', () => {
  const row = (over: object) => ({
    id: 'x', characterId: 'c', toNpcId: null, toFactionId: null, needsNpcId: null, aboutIds: [], sinceTurn: 0, toUnaware: false, needsNpc: null, toName: null, description: 'x', weight: 2, status: 'OPEN' as const, outcome: null, dueAtHours: null, overdueSince: null, turnSettled: null, sceneMadeId: null, sceneSettledId: null, endedByEventId: null, ...over,
  })
  it('puts what is pressing first and says so in days', () => {
    expect(describePledges([
      row({ description: 'Some day' }),
      row({ description: 'Soon', toName: 'Mira', weight: 3, dueAtHours: 148 }),
      row({ description: 'Late', toName: 'Vale', dueAtHours: 50 }),
      row({ description: 'Gone', toName: 'Oren', status: 'BROKEN', turnSettled: 2 }),
      row({ description: 'Lost', toName: 'Mira', status: 'FAILED', toUnaware: true, outcome: 'The mine flooded.' }),
      row({ description: 'Done', status: 'KEPT', turnSettled: 2 }),
    ], 100)).toEqual({
      open: ['"Late" (to Vale, OVERDUE by 2 days)', '"Soon" (to Mira, sworn, due in 2 days)', '"Some day"'],
      broken: ['"Gone" (to Oren)'],
      untold: ['"Lost" (to Mira: The mine flooded.)'],
    })
  })
})

describe('namedIn', () => {
  const things = [
    { ids: ['toma'], name: 'Toma Reed', person: true },
    { ids: ['lordA'], name: 'Lord Vale', person: true },
    { ids: ['ann1'], name: 'Ann Hale', person: true },
    { ids: ['ann2'], name: 'Ann Moss', person: true },
    { ids: ['docks'], name: 'The Docks' },
  ]
  it('finds people by first name, places by full name, and nobody by a title or a shared name', () => {
    expect(namedIn('Bring Toma home', things)).toEqual(['toma'])
    expect(namedIn('Hold the docks for a week', things)).toEqual(['docks'])
    expect(namedIn('Swear to any lord who asks', things)).toEqual([])
    expect(namedIn('Find Ann', things)).toEqual([])
    expect(namedIn('Fix the tomahawk', things)).toEqual([])
  })
})

describe('parsePledgeVerdicts', () => {
  it('keeps what is usable and drops the rest', () => {
    expect(parsePledgeVerdicts({ verdicts: [{ promise: 1, verdict: 'stands' }, { promise: 9, verdict: 'kept' }, { promise: 2, verdict: 'maybe' }] }, 2))
      .toEqual([{ promise: 1, verdict: 'stands' }])
    expect(parsePledgeVerdicts({}, 2)).toBeNull()
  })
})
