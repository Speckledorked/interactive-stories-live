import { describe, it, expect } from 'vitest'
import { describePledges, feelingAbout, findPledge } from '../pledges'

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
})

describe('describePledges', () => {
  const row = (over: object) => ({
    id: 'x', toName: null, description: 'x', weight: 2, status: 'OPEN' as const, outcome: null, dueAtHours: null, overdueSince: null, turnSettled: null, ...over,
  })
  it('puts what is pressing first and says so in days', () => {
    expect(describePledges([
      row({ description: 'Some day' }),
      row({ description: 'Soon', toName: 'Mira', weight: 3, dueAtHours: 148 }),
      row({ description: 'Late', toName: 'Vale', dueAtHours: 50 }),
      row({ description: 'Gone', toName: 'Oren', status: 'BROKEN', turnSettled: 2 }),
      row({ description: 'Done', status: 'KEPT', turnSettled: 2 }),
    ], 100)).toEqual({
      open: ['"Late" (to Vale, OVERDUE by 2 days)', '"Soon" (to Mira, sworn, due in 2 days)', '"Some day"'],
      broken: ['"Gone" (to Oren)'],
    })
  })
})
