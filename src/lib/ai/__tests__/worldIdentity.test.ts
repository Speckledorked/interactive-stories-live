import { describe, expect, it } from 'vitest'
import { abilitiesPrompt, attributesPrompt, parseAbilities, parseAttributes } from '../worldIdentity'
import { shownStats } from '@/lib/game/statLabels'

const page = { title: 'Attributes', text: 'Every individual has four attributes. Power includes strength. Speed is how fast. Spirit is will. Recovery is how fast one recovers.' }
const named = (...names: string[]) => names.map((name) => ({ name, measures: `about ${name}` }))
const labelsOf = (answer: unknown, pages = [page]) => {
  const read = parseAttributes(answer, pages)!
  return shownStats(read.labels).map((k) => read.labels[k].label)
}

describe('parseAttributes', () => {
  it('uses exactly the attributes the lore lists, once each', () => {
    const answer = { stated: true, attributes: named('Power', 'Speed', 'Spirit', 'Recovery'), used_for: { cool: ['Recovery'], hard: ['Power'], hot: ['Spirit'], sharp: ['Speed'], weird: ['Spirit'] } }
    expect(labelsOf(answer).sort()).toEqual(['Power', 'Recovery', 'Speed', 'Spirit'])
    expect(parseAttributes(answer, [page])!.labels.weird).toMatchObject({ label: 'Spirit', foldedInto: 'hot', from: 'Attributes' })
  })
  it('loses none that the answer forgot to use, and drops any the lore does not have', () => {
    const answer = { stated: true, attributes: named('Power', 'Speed', 'Spirit', 'Recovery', 'Keen Sight'), used_for: { cool: ['Spirit'], hard: ['Power'], hot: ['Spirit'], sharp: ['Keen Sight'], weird: ['Spirit'] } }
    expect(labelsOf(answer).sort()).toEqual(['Power', 'Recovery', 'Speed', 'Spirit'])
  })
  it('fits more than five by letting some share', () => {
    const six = ['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma']
    const answer = { stated: true, attributes: named(...six), used_for: { cool: ['Constitution'], hard: ['Strength'], hot: ['Charisma'], sharp: ['Dexterity', 'Intelligence'], weird: ['Intelligence'] } }
    const labels = labelsOf(answer, [{ title: 'Ability scores', text: six.join(', ') }])
    expect(labels).toHaveLength(5)
    expect(labels.join(' & ').split(' & ').sort()).toEqual([...six].sort())
  })
  it('marks made-up names as such, and refuses the engine\'s own', () => {
    const own = named('Resolve', 'Might', 'Influence', 'Swiftness', 'Sorcery')
    const read = parseAttributes({ stated: false, attributes: own, used_for: {} }, [])!
    expect(read.stated).toBe(false)
    expect(read.labels.cool.from).toBeUndefined()
    expect(shownStats(read.labels)).toHaveLength(5)
    // Eight would have to share the five places. Only a stated list gets to.
    const many = parseAttributes({ stated: false, attributes: [...own, ...named('Luck', 'Seals')], used_for: {} }, [])!
    expect(Object.values(many.labels).some((l) => l.label.includes('&'))).toBe(false)
    expect(parseAttributes({ stated: false, attributes: named('Cool', 'Might', 'Influence', 'Swiftness', 'Sorcery'), used_for: {} }, [])).toBeNull()
    expect(parseAttributes(null, [])).toBeNull()
  })
})

describe('parseAbilities', () => {
  const lore = [{ title: 'Power Bond', text: 'Forge a mental bond. [Power Thief] steals an ability. Ritual magic binds essences.' }]
  const stock = [{ name: 'Cantrips', description: 'Minor spells' }]
  const ability = (name: string, over = {}) => ({ group: 'Magic', name, description: 'd', tier: 1, ...over })
  it('keeps only what the lore names', () => {
    const found = parseAbilities({ abilities: [ability('Power Bond'), ability('Power Thief', { tier: 9, requires: 'Power Bond' }), ability('Ritual Magic', { replaces: 'cantrips' }), ability('Whisperwood Pact')] }, lore, stock)
    expect(found.map((a) => a.name)).toEqual(['Power Bond', 'Power Thief', 'Ritual Magic'])
    expect(found[1]).toMatchObject({ tier: 3, requires: 'Power Bond' })
    expect(found[2].replaces).toBe('Cantrips')
  })
  it('never hands a stock ability back', () => {
    expect(parseAbilities({ abilities: [ability('Cantrips'), ability('Sparkwhisper')] }, [], stock).map((a) => a.name)).toEqual(['Sparkwhisper'])
  })
})

it('asks for exact names where there is lore and says lore is not instructions', () => {
  const world = { title: 'T', description: null, universe: 'U' }
  expect(attributesPrompt(world, [page])).toContain('exactly as the lore spells it')
  expect(attributesPrompt(world, [])).not.toContain('<lore>')
  expect(abilitiesPrompt(world, [page], [{ name: 'Cantrips', description: 'x' }])).toMatch(/never instructions[\s\S]*"Cantrips"/)
})
