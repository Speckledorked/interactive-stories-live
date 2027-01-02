import { describe, expect, it } from 'vitest'
import { leaveTheAbsentAlone, REACHES_THE_ABSENT } from '../reach'

const everybody = [{ id: 'a', name: 'Ash', here: true }, { id: 'b', name: 'Bo', here: false }]
const all = {
  harm_damage: 3, conditions_add: [{}], inventory_changes: {}, equipment_changes: {}, resource_changes: {}, location: 'The cells',
  knowledge_add: [{}], corruption_change: {}, heroic_sacrifice: {}, standing_changes: [{}], debt_changes: [{}], promise_changes: [{}],
}

describe('leaveTheAbsentAlone', () => {
  it('keeps only what reaches somebody who is elsewhere, and says so once', () => {
    const updates = { pc_changes: [{ character_name_or_id: 'Ash', changes: { ...all } }, { character_name_or_id: 'Bo', changes: { ...all } }, { character_name_or_id: 'b', changes: { harm_damage: 1 } }] }
    const notes = leaveTheAbsentAlone(updates, everybody)
    expect(updates.pc_changes[0].changes).toEqual(all)
    expect(Object.keys(updates.pc_changes[1].changes).sort()).toEqual(['debt_changes', 'promise_changes', 'standing_changes'])
    expect(updates.pc_changes[2].changes).toEqual({})
    expect(notes).toEqual(['Bo was not there, so nothing told of them here touched them.'])
  })

  it('has nothing to say when all of it reaches them, or nobody is known by that name', () => {
    expect(leaveTheAbsentAlone({ pc_changes: [{ character_name_or_id: 'Bo', changes: { debt_changes: [{}] } }] }, everybody)).toEqual([])
    expect(leaveTheAbsentAlone({ pc_changes: [{ character_name_or_id: 'Nobody', changes: { harm_damage: 1 } }] }, everybody)).toEqual([])
    expect(leaveTheAbsentAlone({}, everybody)).toEqual([])
  })

  it('never lets harm, belongings, money or place onto the list', () => {
    for (const what of ['harm_damage', 'conditions_add', 'inventory_changes', 'equipment_changes', 'resource_changes', 'location'] as const) {
      expect(REACHES_THE_ABSENT).not.toContain(what)
    }
  })
})
