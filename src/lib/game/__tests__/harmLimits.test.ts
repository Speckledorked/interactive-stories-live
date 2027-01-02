import { describe, expect, it } from 'vitest'
import { harmLimits, keepHarmWithinLimits, UNROLLED_HARM, type HarmLimits } from '../harmLimits'
import { parseClassifications, type ActionMechanics } from '../resolution'

const characters = [{ id: 'a', name: 'Ash' }, { id: 'b', name: 'Bo' }]
const npcs = [{ id: 'g', name: 'Guard', importance: 1 }, { id: 'q', name: 'The Queen', importance: 5 }]
const roll = (who: 'a' | 'b', harm: HarmLimits, against?: string) =>
  ({ characterId: who, characterName: who === 'a' ? 'Ash' : 'Bo', harm, against }) as ActionMechanics
const hurt = (pcs: [string, number?][], npcsHurt: [string, number, string?][] = []) => ({
  pc_changes: pcs.map(([character_name_or_id, harm_damage]) => ({ character_name_or_id, changes: harm_damage === undefined ? {} : { harm_damage } })),
  npc_changes: npcsHurt.map(([npc_name_or_id, harm_damage, harm_damage_dealt_by]) => ({ npc_name_or_id, changes: { harm_damage, harm_damage_dealt_by } })),
})
type Hurt = Parameters<typeof keepHarmWithinLimits>[0]
const settle = (updates: Hurt, rolls: ActionMechanics[] = []) => {
  const notes = keepHarmWithinLimits(updates, rolls, characters, npcs)
  return { notes, pcs: updates.pc_changes?.map((c) => c.changes.harm_damage), npcs: updates.npc_changes?.map((c) => c.changes?.harm_damage) }
}

describe('harmLimits', () => {
  it('goes up as the roll gets worse and the danger greater, and the harm done goes down', () => {
    for (const danger of ['light', 'serious', 'deadly'] as const) {
      const [strong, weak, miss] = (['strongHit', 'weakHit', 'miss'] as const).map((o) => harmLimits(o, danger, true))
      expect(strong.most).toBeLessThanOrEqual(1)
      expect(strong.most).toBeLessThan(weak.most)
      expect(weak.most).toBeLessThan(miss.most)
      expect(strong.deals).toBeGreaterThan(weak.deals)
      expect(weak.deals).toBeGreaterThan(miss.deals)
      for (const l of [strong, weak, miss]) expect(l.least).toBeLessThanOrEqual(l.most)
    }
    expect(harmLimits('miss', 'serious', true).least).toBeGreaterThan(0)
    expect(harmLimits('miss', 'serious', false).least).toBe(0)
    expect(harmLimits('miss', 'light', true, true).least).toBe(harmLimits('miss', 'light', true).least + 1)
  })
})

describe('keepHarmWithinLimits', () => {
  it('leaves alone what is inside', () => {
    expect(settle(hurt([['Ash', 2]], [['Guard', 3, 'Ash']]), [roll('a', { least: 1, most: 3, deals: 4 })]))
      .toEqual({ notes: [], pcs: [2], npcs: [3] })
  })

  it('brings too much down, over everything that hurt them, and says so without a number', () => {
    const r = settle(hurt([['Ash', 2], ['a', 4]], [['guard', 6, 'Ash']]), [roll('a', { least: 0, most: 3, deals: 2 })])
    expect(r).toMatchObject({ pcs: [2, 1], npcs: [2] })
    expect(r.notes).toHaveLength(2)
    expect(r.notes.join()).not.toMatch(/\d/)
  })

  it('brings too little up, reported or not', () => {
    const rolls = [roll('a', { least: 2, most: 5, deals: 0 })]
    expect(settle(hurt([['Ash']]), rolls).pcs).toEqual([2])
    expect(settle({}, rolls).pcs).toEqual([2])
  })

  it('limits harm nobody rolled for', () => {
    expect(settle(hurt([['Bo', 6]], [['Guard', 6], ['The Queen', 6]])))
      .toMatchObject({ pcs: [UNROLLED_HARM], npcs: [6, 4] })
  })

  it('adds up everybody who went for the same person, and counts one player going for another', () => {
    const both = [roll('a', { least: 0, most: 1, deals: 3 }, 'The Queen'), roll('b', { least: 0, most: 1, deals: 2 }, 'The Queen')]
    expect(settle(hurt([], [['The Queen', 6]]), both).npcs).toEqual([5])
    expect(settle(hurt([['Bo', 4]]), [roll('a', { least: 0, most: 1, deals: 4 }, 'Bo'), roll('b', { least: 0, most: 0, deals: 4 })]).pcs).toEqual([4])
  })
})

it('reads who an action would hurt only from who is there', () => {
  const read = (against: string, danger?: string) => parseClassifications(
    { classifications: [{ action_index: 0, move_name: 'no_roll', against, danger }] }, 1, { npcNames: ['Guard'], characterNames: ['Bo'] })[0]
  expect(read('guard', 'deadly')).toMatchObject({ against: 'Guard', danger: 'deadly' })
  expect(read('bo', 'very')).toMatchObject({ against: 'Bo', danger: null })
  expect(read('a dragon').against).toBeNull()
})
