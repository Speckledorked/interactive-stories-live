import { describe, expect, it } from 'vitest'
import { parseAdvancementTrack } from '../advancementTrack'
import { withPower } from '../archetypeLoadout'
import { cardStart } from '../cardStarts'
import { rankChoices } from '../rankPowers'

const world = (over: object = {}) => parseAdvancementTrack({
  tiers: [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }],
  slotGroups: [{ key: 'arts', label: 'Arts', capacity: 1, domain: 'Art' }], rankTakes: ['Art'], ...over,
})!
const node = (key: string, domain = 'Art', needs: string[] = [], tier = 1) => ({ id: `id-${key}`, key, name: key, domain, tier, description: null, prerequisites: needs.map((n) => ({ prerequisiteCapabilityId: `id-${n}` })) })
const nodes = [node('dread', 'Art', [], 3), node('fire'), node('sea'), node('storm', 'Art', ['fire']), node('riding', 'Trade')]
const card = (over: object = {}) => ({ name: 'Scout', description: 'A hunter.', originFamiliarity: 'NATIVE', startingTier: 'Bronze', startingCapabilityKeys: [] as string[], ...over })

describe('what can be chosen', () => {
  it('is the simplest of the right kind, lowest first', () => {
    expect(rankChoices(world(), nodes).map((c) => c.name)).toEqual(['fire', 'sea', 'dread'])
  })
  it('brings what it builds on, and leaves out what builds on something unknown or does not fit', () => {
    const deep = [node('storm', 'Art', ['rite']), node('rite', 'Lore'), node('veil', 'Art', ['hidden'])]
    expect(rankChoices(world(), deep).map((c) => c.adds)).toEqual([['id-storm', 'id-rite']])
    expect(rankChoices(world(), [node('a', 'Art', ['b']), node('b', 'Art', ['a'])])).toEqual([])
  })
  it('is nothing where a rank is a title, or nobody has said', () => {
    expect(rankChoices(world({ rankTakes: [] }), nodes)).toEqual([])
    expect(rankChoices(world({ rankTakes: undefined }), nodes)).toEqual([])
    expect(rankChoices(null, nodes)).toEqual([])
  })
})

describe('a premade character whose rank takes a power', () => {
  it('keeps the rank and has one that suits them', () => {
    const glimpsing = cardStart(card({ glimpseCapabilityKeys: ['riding', 'sea'] }), nodes, world())
    expect(glimpsing).toMatchObject({ startingTier: 'bronze', startingCapabilityIds: ['id-sea'], powerId: 'id-sea', startsAs: 'Begins at Bronze and already has sea.' })
    expect(cardStart(card({ description: 'Born of fire.' }), nodes, world()).powerId).toBe('id-fire')
    // Nothing to go by: never the strongest, and the same each time.
    const plain = cardStart(card(), nodes, world())
    expect(['id-fire', 'id-sea']).toContain(plain.powerId)
    expect(cardStart(card(), nodes, world())).toEqual(plain)
  })
  it('keeps its other powers when another is tapped', () => {
    const start = cardStart(card({ startingCapabilityKeys: ['riding'] }), nodes, world())
    const changed = withPower({ id: 'c', ...card(), ...start } as any, 'id-dread')
    expect(changed.startingCapabilityIds!.sort()).toEqual(['id-dread', 'id-riding'])
    expect(changed.startsAs).toContain('dread')
    expect(withPower(changed, 'nonsense')).toBe(changed)
  })
  it('has nothing to choose when the card came with one, and no rank where the world has none to give', () => {
    expect(cardStart(card({ startingCapabilityKeys: ['fire'] }), nodes, world()).powers).toBeUndefined()
    const bare = cardStart(card(), [node('riding', 'Trade')], world())
    expect(bare).toMatchObject({ startingTier: 'none', startingCapabilityIds: [] })
  })
})
