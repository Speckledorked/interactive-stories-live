import { describe, it, expect } from 'vitest'
import { describePrices, supplyOf, tellShortage, type Inflow } from '../scarcity'

const town = { id: 'a', conditionScore: 65, isContested: false, resourceSlots: ['grain'] }
const mine = (shut: Inflow['shut']): Inflow => ({ from: { name: 'Deepmine', resourceSlots: ['ore'] }, shut })
const farm = (shut: Inflow['shut']): Inflow => ({ from: { name: 'Lowfield', resourceSlots: ['grain'] }, shut })

describe('what a place is short of', () => {
  it('is nothing out of the ordinary when nothing is wrong', () => {
    const s = supplyOf(town, [mine(null)], null)
    expect([s.strain, describePrices(s), tellShortage(s)]).toEqual([0, null, null])
  })

  it('is what came by the road that closed, and says why', () => {
    const s = supplyOf(town, [mine('STOPPED'), farm(null)], null)
    expect(s).toMatchObject({ strain: 1, short: ['metal and tools'], because: ['nothing is getting through from Deepmine'] })
    expect(tellShortage(s)).toBe('Short of metal and tools. Nothing is getting through from Deepmine.')
    expect(tellShortage(supplyOf(town, [mine('WEATHER'), farm(null)], null))).toContain('The weather has closed the road from Deepmine')
  })

  it('is not what the place makes for itself, until it cannot', () => {
    expect(supplyOf(town, [farm('STOPPED'), mine(null)], null).short).toEqual(['goods from elsewhere'])
    expect(supplyOf({ ...town, conditionScore: 40 }, [mine(null)], null).short).toEqual(['food'])
  })

  it('gets worse as troubles pile up', () => {
    const strains = [
      supplyOf(town, [mine(null)], 'House Ash'), supplyOf(town, [mine('STOPPED')], null),
      supplyOf({ ...town, conditionScore: 20, isContested: true }, [mine('STOPPED')], 'House Ash'),
    ]
    expect(strains.map((s) => s.strain)).toEqual([1, 2, 3])
    expect(strains.map(describePrices).map((p) => /half as much again|twice|ordinary sellers have none/.exec(p!)![0])).toEqual(['half as much again', 'twice', 'ordinary sellers have none'])
    expect(describePrices(strains[0])).toContain('the stores of House Ash have run down')
  })

  it('names nowhere the party has not found', () => {
    expect(supplyOf(town, [{ from: null, shut: 'STOPPED' }], null).because).toEqual(['trade is being stopped on the road'])
  })

  it('is cheap where a place is thriving and its roads are open', () => {
    const s = supplyOf({ ...town, conditionScore: 90 }, [mine(null)], null)
    expect(describePrices(s)).toContain('under the usual')
    expect(supplyOf({ ...town, conditionScore: 90 }, [mine('STOPPED')], null).plenty).toBe(false)
  })

  it('gives a player no figures', () => {
    for (const s of [supplyOf(town, [mine('STOPPED')], 'House Ash'), supplyOf({ ...town, conditionScore: 10 }, [], null)]) expect(tellShortage(s)).not.toMatch(/\d|times|twice/)
  })
})
