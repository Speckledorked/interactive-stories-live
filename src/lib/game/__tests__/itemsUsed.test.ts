import { describe, expect, it } from 'vitest'
import { PCChangesSchema } from '@/lib/contract/schema'
import { settleItemsUsed } from '../itemsUsed'

const salve = (quantity?: number) => ({ id: 's', name: 'Salve', quantity, effect: { kind: 'heal', amount: 2, description: 'x' } })
const people = (item: object) => [{ id: 'a', name: 'Ash', inventory: { items: [item] } }, { id: 'b', name: 'Bo', inventory: null }]
const npcs = [{ id: 'n', name: 'Old Marta' }]
type Updates = Parameters<typeof settleItemsUsed>[0]
const settle = (inventory_changes: object, item: object = salve(3), more: object = {}) => {
  const updates = { pc_changes: [{ character_name_or_id: 'Ash', changes: { inventory_changes } }], ...more } as Updates
  settleItemsUsed(updates, people(item), npcs)
  const mine = updates.pc_changes![0].changes
  return { ...mine.inventory_changes, mine: mine.harm_healing, updates }
}

describe('settleItemsUsed', () => {
  it('heals the one it was used on, and takes it from the one who carried it', () => {
    const r = settle({ items_used: [{ item: 'salve', on: 'Bo' }] })
    expect(r).toMatchObject({ items_modify: [{ id: 's', quantity_delta: -1 }], items_remove: [], mine: undefined })
    expect(r.items_used).toBeUndefined()
    expect(r.updates.pc_changes![1]).toEqual({ character_name_or_id: 'b', changes: { harm_healing: 2 } })
  })

  it('heals the one who carried it when nobody else is named', () => {
    expect(settle({ items_used: [{ item: 's', quantity: 2 }] })).toMatchObject({ mine: 4, items_modify: [{ quantity_delta: -2 }] })
  })

  it('heals somebody who is nobody’s character, on top of what was already told', () => {
    const r = settle({ items_used: [{ item: 's', on: 'old marta' }] }, salve(1), { npc_changes: [{ npc_name_or_id: 'Old Marta', changes: { harm_healing: 1 } }] })
    expect(r.updates.npc_changes).toEqual([{ npc_name_or_id: 'Old Marta', changes: { harm_healing: 3 } }])
    expect(r.items_remove).toEqual(['s'])
  })

  it('uses no more than there is, over every use, and counts one told twice once', () => {
    const r = settle({ items_used: [{ item: 's', on: 'Bo' }, { item: 's', quantity: 5 }], items_remove: ['Salve', 'rope'], items_modify: [{ id: 's', quantity_delta: -1 }] })
    expect(r).toMatchObject({ mine: 4, items_remove: ['rope', 's'], items_modify: [] })
    expect(settle({ items_used: [{ item: 's' }] }, salve(undefined)).items_remove).toEqual(['s'])
  })

  it('heals nobody with what was not there, does not heal, or was used on nobody known', () => {
    expect(settle({ items_used: [{ item: 'elixir' }] })).toMatchObject({ mine: undefined })
    expect(settle({ items_used: [{ item: 'rope' }] }, { id: 'r', name: 'Rope', quantity: 1 })).toMatchObject({ mine: undefined, items_remove: ['r'] })
    const r = settle({ items_used: [{ item: 's', on: 'a stranger' }] })
    expect(r).toMatchObject({ mine: undefined, items_modify: [{ quantity_delta: -1 }] })
    expect(r.updates.pc_changes).toHaveLength(1)
  })

  it('is something the narrator can report', () => {
    const entry = { character_name_or_id: 'Ash', changes: { inventory_changes: { items_used: [{ item: 's', on: 'Bo' }] } } }
    expect(PCChangesSchema.parse(entry)).toEqual(entry)
  })
})
