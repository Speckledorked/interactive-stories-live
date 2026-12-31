import { describe, it, expect } from 'vitest'
import { howFar, whatItCost } from '@/components/downtime/Downtime'
import { isTelling, whatHappens } from '../ai-downtime-service'
import { describeSpent } from '../betweenScenes'
import { parseFound } from '../downtimeSecrets'
import { riskHere, strainOf } from '../surroundings'

const quiet = { conditionScore: 65, isContested: false, stormy: false, fought: false }

describe('the state of the place', () => {
  it('makes things riskier in trouble and safer in a thriving, quiet town', () => {
    expect(strainOf(quiet)).toBe(0)
    expect(strainOf({ ...quiet, conditionScore: 90 })).toBe(-1)
    for (const trouble of [{ conditionScore: 30 }, { isContested: true }, { stormy: true }, { fought: true }]) {
      expect(strainOf({ ...quiet, conditionScore: 90, ...trouble })).toBe(1)
    }
    expect([riskHere('low', 1), riskHere('high', 1), riskHere('medium', -1), riskHere('low', -1), riskHere(null, 0)]).toEqual(['medium', 'high', 'low', 'low', 'medium'])
  })

  it('brings more setbacks, and so takes longer', () => {
    const over = (strain: number) => Array.from({ length: 300 }, (_, i) => {
      let est = 6
      for (let day = 0; day < est && day < 60; day++) est = whatHappens({ id: `a${i}`, estimatedDays: est, riskLevel: 'medium' }, day, day + 1, strain).estimatedDays
      return est
    }).reduce((a, b) => a + b, 0) / 300
    expect(over(1)).toBeGreaterThan(over(0))
    expect(over(0)).toBeGreaterThan(over(-1))
  })
})

describe('what there is to tell', () => {
  it('always has something for the first day, and never more than two however long it has been', () => {
    const activity = { id: 'a', estimatedDays: 30, riskLevel: 'high' }
    expect(whatHappens(activity, 0, 1, 0).days).toHaveLength(1)
    expect(whatHappens(activity, 0, 30, 0).days).toHaveLength(2)
    expect(isTelling(15, 30)).toBe(true)
    expect(isTelling(24, 30)).toBe(true)
  })

  it('does not tell a day twice', () => {
    expect(whatHappens({ id: 'a', estimatedDays: 30, riskLevel: 'high' }, 0, 1, 0, new Set([1])).days).toEqual([])
  })
})

describe('what they found out', () => {
  const found = (secretsUncovered: unknown) => parseFound({ knowledge: { secretsUncovered } })
  it('reads whatever shape it comes in', () => {
    expect(found(['The mayor is broke'])).toEqual([{ secret: 'The mayor is broke', certain: true }])
    expect(found([{ id: '[abc123]', certain: false, how: 'A torn page' }, {}, null, 4])).toEqual([{ id: 'abc123', about: undefined, secret: '', certain: false, how: 'A torn page' }])
    expect(found('nothing')).toEqual([])
    expect(parseFound(null)).toEqual([])
  })
})

describe('how it reads', () => {
  it('to the player', () => {
    expect(howFar({ day: 0, estimatedDays: 9 })).toBe('You have only just begun. It should take about 9 days.')
    expect(howFar({ day: 1, estimatedDays: 9 })).toBe('You are a day in, with about 8 days to go.')
    expect(howFar({ day: 8, estimatedDays: 9 })).toBe('You are 8 days in, and nearly done.')
    expect(whatItCost({ gold: 0 })).toBe('')
    expect(whatItCost({ gold: 5, items: [{ name: 'Iron bar', quantity: 2 }], favor: { counterparty_name: 'Hald' } })).toBe('It cost you 5 gold, 2 Iron bar. You owe Hald for it.')
  })

  it('to the storyteller, who is never given what they found out', () => {
    const spent = { summary: 'Watching the mayor.', status: 'ACTIVE', currentDay: 3, estimatedDays: 9, outcomes: null, events: [{ dayNumber: 2, eventText: 'You are noticed.' }, { dayNumber: 5, eventText: 'Later.' }] }
    expect(describeSpent('Arden', spent)).toBe('Arden is in the middle of this: Watching the mayor. (3 days in, about 6 days to go). Last: You are noticed.')
    const done = describeSpent('Arden', { ...spent, status: 'COMPLETED', outcomes: { primaryOutcome: 'You learned something.', narrative: 'The mayor is broke.' } })
    expect(done).toContain('You learned something.')
    expect(done).not.toContain('broke')
  })
})
