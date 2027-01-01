// What a character has on them: what the narrator is told of it, and keeping
// the two places a thing can be written (worn or wielded, and carried) agreed.

import type { CharacterInventory, InventoryItem } from './inventory'

export const SLOTS = ['weapon', 'armor', 'misc'] as const
export type Slot = (typeof SLOTS)[number]
export type Equipment = Partial<Record<Slot, string | null>>

const MOST_ITEMS = 40
const LONGEST = 80

const same = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase()
const tidy = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, LONGEST)
const count = (item: InventoryItem) => (Number(item.quantity) > 0 ? Number(item.quantity) : 1)

/** Pure. The narrator names an item by its id or by what it is called. */
export const itemIndex = (items: InventoryItem[], idOrName: string): number => {
  const byId = items.findIndex((i) => i.id === idOrName)
  return byId !== -1 ? byId : items.findIndex((i) => same(i.name, idOrName))
}

/** Pure. Lines for the narrator. Having nothing is said too: left out, it reads as not known. */
export function describePossessions(c: { equipment?: unknown; inventory?: unknown; resources?: unknown }): string[] {
  const equipment = (c.equipment ?? {}) as Equipment
  const held = tidy(equipment.weapon)
  const worn = tidy(equipment.armor)
  const other = tidy(equipment.misc)
  const listed = (c.inventory as CharacterInventory | null | undefined)?.items
  const items = (Array.isArray(listed) ? listed : []).filter((i) => i && tidy(i.name))
  const more = items.length - MOST_ITEMS
  const gold = Number((c.resources as { gold?: unknown } | null | undefined)?.gold)
  return [
    `Weapon: ${held || 'none'}. Wearing: ${worn || 'ordinary clothes'}.${other ? ` Also has: ${other}.` : ''}`,
    `Carrying: ${items.length === 0 ? 'nothing else' : items.slice(0, MOST_ITEMS).map((i) => `${tidy(i.name)}${count(i) > 1 ? ` x${count(i)}` : ''} [id ${tidy(i.id)}]`).join('; ')}${more > 0 ? `; and ${more} more things` : ''}`,
    `Money: ${Number.isFinite(gold) && gold > 0 ? Math.floor(gold) : 'none'}`,
  ]
}

/**
 * Pure. A thing can be written both as wielded and as carried, and losing it is
 * often reported for only one of the two. Takes it out of the other.
 *
 * `lost` is what each slot held before it was emptied; `gone` is what was
 * carried and no longer is.
 */
export function settleLosses(equipment: Equipment, items: InventoryItem[], lost: string[], gone: string[]): { equipment: Equipment; items: InventoryItem[] } {
  const settled = { ...equipment }
  for (const slot of SLOTS) {
    if (gone.some((name) => same(name, settled[slot])) && !items.some((i) => same(i.name, settled[slot]))) settled[slot] = ''
  }
  let left = items
  for (const name of lost) {
    // Already reported on both sides.
    if (gone.some((g) => same(g, name))) continue
    const at = left.findIndex((i) => same(i.name, name))
    if (at === -1) continue
    left = count(left[at]) > 1
      ? left.map((i, n) => (n === at ? { ...i, quantity: count(i) - 1 } : i))
      : left.filter((_, n) => n !== at)
  }
  return { equipment: settled, items: left }
}
