import { describe, expect, it } from 'vitest'
import { parseAdvancementTrack, rankLacks, rankless, rankTakesLabels, withKnownTakes } from '../advancementTrack'
import { cardStart } from '../cardStarts'
import { needsAsking } from '../rankNeeds'

const tiers = [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }]
/** true: a rank takes an Art. false: it is a title. Nothing: never asked. */
const world = (needed?: boolean, rungs = tiers) =>
  parseAdvancementTrack({ tiers: rungs, slot_groups: [{ key: 'arts', label: 'Arts', capacity: 2, domain: 'Art' }], ...(needed === undefined ? {} : { rank_takes: needed ? ['Art'] : [] }) })!
const art = { id: 'a', key: 'fire', name: 'Fire', domain: 'Art', prerequisites: [] }
const card = (startingCapabilityKeys: string[] = []) => ({ originFamiliarity: 'NATIVE', startingTier: 'Bronze', startingCapabilityKeys })

describe('a rank that takes a power', () => {
  it('is lacking something only when the world says it takes one and none is held', () => {
    expect(rankLacks(world(true), 'bronze', [])).toBe(true)
    expect(rankLacks(world(true), 'bronze', ['art '])).toBe(false)
    expect(rankLacks(world(false), 'bronze', [])).toBe(false)
    expect(rankLacks(world(), 'bronze', [])).toBe(false)
    expect(rankLacks(world(true), null, [])).toBe(false)
  })
  it('holds in a world whose powers fill no slots, and any one kind will do', () => {
    const plain = parseAdvancementTrack({ tiers, slot_groups: [], rank_takes: ['Blade', 'Wind'] })!
    expect(rankLacks(plain, 'iron', ['Cooking'])).toBe(true)
    expect(rankLacks(plain, 'iron', ['wind'])).toBe(false)
    expect(rankTakesLabels(plain)).toEqual(['Blade', 'Wind'])
    expect(rankTakesLabels(world(true))).toEqual(['Arts'])
  })
  it('never asks for a power this world does not have', () => {
    expect(withKnownTakes(world(true), ['art', 'Craft']).rankTakes).toEqual(['art'])
    expect(needsAsking(withKnownTakes(world(true), ['Craft']))).toBe(true)
    expect(withKnownTakes(world(false), ['Craft']).rankTakes).toEqual([])
  })
  it('asks nothing of a rung that means having no rank', () => {
    const open = world(true, [{ key: 'unranked', label: 'Unranked' }, ...tiers])
    expect(rankLacks(open, 'unranked', [])).toBe(false)
    expect(rankless(open)).toBe('unranked')
    expect(rankless(world(true))).toBeNull()
  })
  it('is not given by a card in a world with no such power, and brings one in a world that has it', () => {
    expect(cardStart(card(['gone']), [], world(true)).startingTier).toBe('none')
    expect(cardStart(card(['gone']), [art], world(true))).toMatchObject({ startingTier: 'bronze', startingCapabilityIds: [art.id] })
    expect(cardStart(card(['fire']), [art], world(true)).startingTier).toBe('bronze')
    expect(cardStart(card(), [art], world(false)).startingTier).toBe('bronze')
  })
  it('keeps the answer once it has one, and asks only where there are ranks', () => {
    expect(needsAsking(world())).toBe(true)
    expect(needsAsking(parseAdvancementTrack(world(false)))).toBe(false)
    expect(needsAsking(parseAdvancementTrack({ tiers: [], slotGroups: world().slotGroups }))).toBe(false)
  })
})
