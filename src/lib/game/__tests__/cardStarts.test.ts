import { describe, expect, it } from 'vitest'
import { buildStartsPrompt, cardPowers, cardStart, parseStart } from '../cardStarts'
import { parseAdvancementTrack } from '../advancementTrack'

const track = parseAdvancementTrack({
  tiers: [{ key: 'iron', label: 'Iron Rank' }, { key: 'bronze', label: 'Bronze Rank' }, { key: 'silver', label: 'Silver Rank' }],
  slotGroups: [{ key: 'essences', label: 'Essences', capacity: 2, domain: 'Essence' }],
})!
const node = (key: string, domain = 'Essence', needs: string[] = []) => ({ id: `id-${key}`, key, name: key, domain, prerequisites: needs.map((n) => ({ prerequisiteCapabilityId: `id-${n}` })) })
const nodes = [node('might'), node('swift'), node('sun'), node('ritual', 'Magic'), node('great-ritual', 'Magic', ['ritual'])]
const card = (startingTier: string | null, startingCapabilityKeys: string[] = [], originFamiliarity = 'NATIVE') => ({ startingTier, startingCapabilityKeys, originFamiliarity })

describe('parseStart', () => {
  it('tells no rank from nothing said', () => {
    expect(parseStart({ starting_rank: 'None' }).startingTier).toBe('none')
    expect(parseStart({}).startingTier).toBeNull()
    expect(parseStart({ starting_rank: ' Bronze Rank ', starting_capability_keys: ['a', 'a', 3] })).toEqual({ startingTier: 'Bronze Rank', startingCapabilityKeys: ['a'] })
  })
})

describe('cardPowers', () => {
  it('drops what rests on something the card lacks', () => {
    expect(cardPowers(['great-ritual'], nodes, track)).toEqual([])
    expect(cardPowers(['great-ritual', 'ritual'], nodes, track)).toHaveLength(2)
  })
  it('keeps to what this world allows, and to what exists', () => {
    expect(cardPowers(['might', 'swift', 'sun', 'gone'], nodes, track).map((n) => n.key)).toEqual(['might', 'swift'])
  })
})

describe('cardStart', () => {
  it('starts two people of one world at different levels', () => {
    expect(cardStart(card('none'), nodes, track)).toEqual({ startingTier: 'none', startingCapabilityIds: [], startsAs: 'Begins without a rank.' })
    expect(cardStart(card('Bronze Rank', ['might', 'ritual']), nodes, track)).toEqual({
      startingTier: 'bronze', startingCapabilityIds: ['id-might', 'id-ritual'], startsAs: 'Begins at Bronze Rank and already has might, ritual.',
    })
    expect(cardStart(card('none', ['ritual']), nodes, track).startsAs).toBe('Begins without a rank, but already has ritual.')
  })
  it('goes by where they come from when the card does not say, or names a rank this world lacks', () => {
    expect(cardStart(card(null), nodes, track).startingTier).toBe('iron')
    expect(cardStart(card('Mythril'), nodes, track).startingTier).toBe('iron')
    expect(cardStart(card(null, [], 'OUTSIDER'), nodes, track).startingTier).toBe('none')
  })
  it('says nothing of ranks in a world without them', () => {
    expect(cardStart(card('Bronze Rank', ['ritual']), nodes, null)).toEqual({ startingTier: null, startingCapabilityIds: ['id-ritual'], startsAs: 'Already has ritual.' })
    expect(cardStart(card(null), nodes, null).startsAs).toBeNull()
  })
})

it('shows the model what each power builds on', () => {
  expect(buildStartsPrompt('x', track, nodes, [{ name: 'Scout', description: 'A hunter.' }])).toContain('great-ritual (Magic, builds on ritual)')
})
