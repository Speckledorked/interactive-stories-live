import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ai/askForJson', () => ({ askForJson: vi.fn() }))
import { askForJson } from '@/lib/ai/askForJson'
import { settleItemsUsed } from '../itemsUsed'
import { doubts, readGone, reportSpent } from '../spentItems'

const heal = { kind: 'heal' as const, amount: 2, description: '' }
const cast = () => [
  { id: 'a', name: 'Ash', equipment: { weapon: 'Belt knife' }, inventory: { items: [{ id: 'r', name: 'Ration packs', quantity: 3 }, { id: 'p', name: 'Red potion', effect: heal }, { id: 'l', name: 'Lantern' }] } },
  { id: 'b', name: 'Bryn', equipment: null, inventory: null },
]
const act = (action_text: string) => [{ character_id: 'a', action_text }]
/** What is told, what the question brings back, and what the world is then changed by. */
const turn = async (text: string, gone: object[], told: object = {}) => {
  vi.mocked(askForJson).mockImplementation(async (_q, read) => read({ gone }))
  const response = { scene_text: 'x', world_updates: { pc_changes: [{ character_name_or_id: 'Ash', changes: told }] } } as any
  await reportSpent('c', 's', response, act(text), cast())
  settleItemsUsed(response.world_updates, cast(), [])
  return response.world_updates.pc_changes
}
beforeEach(() => vi.clearAllMocks())

describe('what there is to ask about', () => {
  const names = (text: string, told: object = {}) => doubts(act(text), cast(), { pc_changes: [{ character_name_or_id: 'Ash', changes: told }] } as any).map((d) => d.name)
  it('is what their action names and they have', () => {
    expect(names('I throw the bag of rations at it')).toEqual(['Ration packs'])
    expect(names('I hurl my knife')).toEqual(['Belt knife'])
    expect(names('I run')).toEqual([])
  })
  it('leaves out what was already told, however it was told', () => {
    for (const told of [
      { inventory_changes: { items_modify: [{ id: 'r', quantity_delta: -1 }] } },
      { inventory_changes: { items_remove: ['ration packs'] } },
      { inventory_changes: { items_used: [{ item: 'r' }] } },
    ]) expect(names('I throw the rations', told)).toEqual([])
    expect(names('I hurl my knife', { equipment_changes: { weapon: { action: 'remove', value: '' } } })).toEqual([])
  })
})

it('asks nothing when nothing is in doubt', async () => {
  await turn('I run', [])
  await turn('I throw the rations', [], { inventory_changes: { items_remove: ['r'] } })
  expect(askForJson).not.toHaveBeenCalled()
})

describe('what the story let go', () => {
  it('comes off, one or all', async () => {
    expect((await turn('I throw a ration pack', [{ n: 1, count: 1 }]))[0].changes.inventory_changes.items_modify).toEqual([{ id: 'r', quantity_delta: -1 }])
    expect((await turn('I throw the rations', [{ n: 1, count: 9 }]))[0].changes.inventory_changes.items_remove).toEqual(['r'])
    expect((await turn('I hurl my knife', [{ n: 1, count: 1 }]))[0].changes.inventory_changes.items_remove).toEqual(['Belt knife'])
  })
  it('stays when the story kept it', async () => {
    expect(await turn('I set the lantern down', [])).toEqual([{ character_name_or_id: 'Ash', changes: {} }])
  })
  it('heals whoever it was used on, and not twice', async () => {
    const [ash, bryn] = await turn('I give Bryn the potion', [{ n: 1, count: 1, used_up: true, to: 'Bryn' }])
    expect(ash.changes.inventory_changes.items_remove).toEqual(['p'])
    expect(bryn).toEqual({ character_name_or_id: 'b', changes: { harm_healing: 2 } })
    const told = await turn('I drink the potion', [{ n: 1, count: 1, used_up: true }], { harm_healing: 2 })
    expect(told[0].changes.harm_healing).toBe(2)
    expect(told[0].changes.inventory_changes.items_remove).toEqual(['p'])
  })
  it('goes to the character it was handed to', async () => {
    const changes = await turn('I hand Bryn a ration pack', [{ n: 1, count: 1, to: 'Bryn' }])
    expect(changes[1].changes.inventory_changes.items_add).toEqual([{ id: 'r', name: 'Ration packs', quantity: 1, tags: [] }])
  })
})

it('leaves the sheet as told when no answer comes', async () => {
  vi.mocked(askForJson).mockRejectedValue(new Error('down'))
  const response = { scene_text: 'x', world_updates: {} } as any
  await reportSpent('c', 's', response, act('I throw the rations'), cast())
  expect(response.world_updates).toEqual({})
  expect(readGone({ gone: [{ n: 7 }, { n: 'x' }] }, [])).toEqual([])
  expect(readGone('no', [])).toBeNull()
})
