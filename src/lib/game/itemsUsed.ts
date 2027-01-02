// src/lib/game/itemsUsed.ts
//
// Something used up, and who it was used on (#656). Turned into the plain
// changes the rest of the engine applies: it leaves whoever carried it, and
// what it heals goes to whoever it was used on. Anything that leaves an
// inventory any other way (given, sold, lost) heals nobody.

import { resolveEntityByNameOrId } from './entityResolution'
import { resolveConsumableHeal, type InventoryItem } from './inventory'
import { itemIndex } from './possessions'

interface Use { item: string; quantity?: number; on?: string }
interface Changes {
  harm_healing?: number
  inventory_changes?: {
    items_used?: Use[]
    items_remove?: string[]
    items_modify?: Array<{ id: string; quantity_delta: number }>
  }
}
interface Updates {
  pc_changes?: Array<{ character_name_or_id: string; changes: Changes }>
  npc_changes?: Array<{ npc_name_or_id: string; changes?: { harm_healing?: number } }>
}
interface Named { id: string; name: string }

const find = <T extends Named>(list: T[], ref: string): T | null => {
  const found = resolveEntityByNameOrId(list, ref)
  return found.kind === 'found' ? found.entity : null
}

/** Changes `updates`. Pure otherwise. */
export function settleItemsUsed(updates: Updates, characters: Array<Named & { inventory: unknown }>, npcs: Named[]): void {
  // Everybody's own entry first: one added for a patient holds no uses.
  for (const entry of [...(updates.pc_changes ?? [])]) {
    const inventory = entry.changes?.inventory_changes
    if (!inventory?.items_used?.length) continue
    const uses = inventory.items_used
    delete inventory.items_used
    const who = find(characters, entry.character_name_or_id)
    const carried = ((who?.inventory as { items?: InventoryItem[] } | null)?.items ?? [])

    const left = new Map(carried.map((i) => [i, Number(i.quantity) > 0 ? Number(i.quantity) : 1]))
    const used = new Map<InventoryItem, number>()

    for (const use of uses) {
      const held = carried[itemIndex(carried, use.item)]
      const count = Math.min(Math.max(1, use.quantity ?? 1), left.get(held) ?? 0)
      if (!who || !held || count === 0) continue
      left.set(held, left.get(held)! - count)
      used.set(held, (used.get(held) ?? 0) + count)

      const heals = resolveConsumableHeal(held, count)
      if (heals === 0) continue
      const patient = use.on ? find(characters, use.on) : who
      if (patient) {
        const theirs = updates.pc_changes!.find((c) => find(characters, c.character_name_or_id)?.id === patient.id)
        if (theirs) theirs.changes = Object.assign(theirs.changes ?? {}, { harm_healing: (theirs.changes?.harm_healing ?? 0) + heals })
        else updates.pc_changes!.push({ character_name_or_id: patient.id, changes: { harm_healing: heals } })
        continue
      }
      const other = find(npcs, use.on!)
      if (!other) continue
      const theirs = (updates.npc_changes ??= []).find((c) => find(npcs, c.npc_name_or_id)?.id === other.id)
      if (theirs) theirs.changes = { ...theirs.changes, harm_healing: (theirs.changes?.harm_healing ?? 0) + heals }
      else updates.npc_changes.push({ npc_name_or_id: other.id, changes: { harm_healing: heals } })
    }

    for (const [item, count] of used) {
      // Told twice, as used and as gone: it is one thing.
      const isIt = (ref: string) => itemIndex([item], ref) !== -1
      const gone = (inventory.items_remove ?? []).filter((ref) => !isIt(ref))
      const changed = (inventory.items_modify ?? []).filter((m) => m.quantity_delta > 0 || !isIt(m.id))
      if (left.get(item) === 0) gone.push(item.id)
      else changed.push({ id: item.id, quantity_delta: -count })
      inventory.items_remove = gone
      inventory.items_modify = changed
    }
  }
}
