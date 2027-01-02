// The story says a thing was thrown, drunk or handed over, and nothing was
// reported, so the sheet still has it (#622). When a player's action names
// something they carry and no loss of it was told, one small question settles
// whether the story let it go.

import { askForJson } from '@/lib/ai/askForJson'
import type { AIGMResponse } from '@/lib/contract/narration'
import { resolveEntityByNameOrId } from './entityResolution'
import type { InventoryItem } from './inventory'
import { itemIndex, SLOTS, type Equipment } from './possessions'

type Updates = AIGMResponse['world_updates']
type Changes = NonNullable<Updates['pc_changes']>[number]['changes']
interface Carrier { id: string; name: string; inventory: unknown; equipment: unknown }
/** Something that may have gone. `item` is missing when it is only worn or wielded. */
export interface Doubt { carrier: Carrier; name: string; held: number; item?: InventoryItem }
interface Gone { n: number; count: number; usedUp: boolean; to: string | null }

/** Longer than this and the turn goes on without an answer. */
const PATIENCE_MS = 10_000
const MOST_DOUBTS = 12

const plain = (word: string) => word.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '')
const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2).map(plain)
const SMALL = new Set(['the', 'and', 'for', 'with', 'from', 'some', 'old', 'new', 'small', 'large', 'set', 'pair'])

const who = (list: Carrier[], ref: string) => {
  const found = resolveEntityByNameOrId(list, ref)
  return found.kind === 'found' ? found.entity : null
}
const changesOf = (updates: Updates, carriers: Carrier[], id: string): Changes[] =>
  (updates.pc_changes ?? []).filter((c) => who(carriers, c.character_name_or_id)?.id === id).map((c) => c.changes ?? {})

/** Pure: whether the telling already took any of this from them. */
function toldGone(changes: Changes[], item: InventoryItem): boolean {
  const isIt = (ref: string | undefined) => !!ref && itemIndex([item], ref) !== -1
  return changes.some(({ inventory_changes: bag, equipment_changes: worn }) =>
    bag?.items_used?.some((u) => isIt(u.item)) || bag?.items_remove?.some(isIt) ||
    bag?.items_modify?.some((m) => m.quantity_delta < 0 && isIt(m.id)) ||
    SLOTS.some((slot) => worn?.[slot]?.action === 'remove' && (!worn[slot]!.value || isIt(worn[slot]!.value))))
}

/** Pure: what their own actions name, that they have, and that nobody has said is gone. */
export function doubts(actions: Array<{ character_id: string; action_text: string }>, carriers: Carrier[], updates: Updates): Doubt[] {
  return carriers.flatMap((carrier) => {
    const said = new Set(actions.filter((a) => a.character_id === carrier.id).flatMap((a) => words(a.action_text)))
    if (said.size === 0) return []
    const listed = (carrier.inventory as { items?: InventoryItem[] } | null)?.items
    const items = (Array.isArray(listed) ? listed : []).filter((i) => typeof i?.name === 'string')
    const worn = SLOTS.flatMap((slot) => (carrier.equipment as Equipment | null)?.[slot] || [])
      .filter((name) => typeof name === 'string' && itemIndex(items, name) === -1)
    const has: Doubt[] = [
      ...items.map((item) => ({ carrier, item, name: item.name, held: Number(item.quantity) > 0 ? Number(item.quantity) : 1 })),
      ...worn.map((name) => ({ carrier, name, held: 1 })),
    ]
    const changes = changesOf(updates, carriers, carrier.id)
    return has.filter((d) => words(d.name).some((w) => !SMALL.has(w) && said.has(w)) && !toldGone(changes, d.item ?? { id: d.name, name: d.name }))
  }).slice(0, MOST_DOUBTS)
}

export const buildSpentPrompt = (sceneText: string, list: Doubt[]): string => `THE STORY:
${sceneText}

WHAT THEY HAD WHEN IT BEGAN:
${list.map((d, i) => `${i + 1}. ${d.carrier.name}: ${d.name}${d.held > 1 ? ` (${d.held})` : ''}`).join('\n')}

Which of these does the story plainly show leaving that person for good: eaten, drunk, burned, broken, thrown and not picked up, handed over, sold, taken or lost?
Not these: held, used and kept, put away, drawn, set down within reach, thrown and caught or picked up again, offered and not taken, or only talked about. If the story does not show it, leave it out.

Return {"gone": [{"n": number from the list, "count": how many of them went, "used_up": true if eaten, drunk, applied or burned, "to": "who it was handed to or used on, by name, or null"}]}. An empty list is a common answer.`

/** Pure: the answer, kept to what was asked. Null when it is not one. */
export function readGone(answer: any, list: Doubt[]): Gone[] | null {
  if (!Array.isArray(answer?.gone)) return null
  const seen = new Set<number>()
  return answer.gone.flatMap((g: any) => {
    const doubt = list[Number(g?.n) - 1]
    if (!doubt || seen.has(Number(g.n))) return []
    seen.add(Number(g.n))
    const count = Math.trunc(Number(g.count))
    return [{
      n: Number(g.n), count: Math.min(doubt.held, count > 0 ? count : 1), usedUp: g.used_up === true,
      to: typeof g.to === 'string' && g.to.trim() ? g.to.trim() : null,
    }]
  })
}

/** Changes `updates`, as if the telling had said it. Pure otherwise. */
export function takeOff(gone: Gone[], list: Doubt[], carriers: Carrier[], updates: Updates): void {
  const entries = (updates.pc_changes ??= [])
  const bagOf = (carrier: Carrier) => {
    let entry = entries.find((c) => who(carriers, c.character_name_or_id)?.id === carrier.id)
    if (!entry) entries.push((entry = { character_name_or_id: carrier.id, changes: {} }))
    entry.changes ??= {}
    return (entry.changes.inventory_changes ??= {})
  }
  // Healing that was told is not given again by what it came from.
  const healed = [...entries, ...(updates.npc_changes ?? [])].some((c) => ((c.changes as { harm_healing?: number } | undefined)?.harm_healing ?? 0) > 0)
  for (const { n, count, usedUp, to } of gone) {
    const { carrier, item, name, held } = list[n - 1]
    const bag = bagOf(carrier)
    if (!item) {
      // Worn or wielded, and taken out of its slot by name.
      bag.items_remove = [...(bag.items_remove ?? []), name]
    } else if (usedUp && !healed) {
      bag.items_used = [...(bag.items_used ?? []), { item: item.id || item.name, quantity: count, ...(to ? { on: to } : {}) }]
    } else if (count >= held) {
      bag.items_remove = [...(bag.items_remove ?? []), item.id || item.name]
    } else {
      bag.items_modify = [...(bag.items_modify ?? []), { id: item.id || item.name, quantity_delta: -count }]
    }

    const receiver = to && !usedUp ? who(carriers, to) : null
    if (!receiver || receiver.id === carrier.id) continue
    const theirs = bagOf(receiver)
    const given = changesOf(updates, carriers, receiver.id).some((c) =>
      c.inventory_changes?.items_add?.some((i) => itemIndex([{ id: item?.id ?? name, name }], i.id) !== -1 || itemIndex([{ id: name, name }], i.name) !== -1) ||
      SLOTS.some((slot) => c.equipment_changes?.[slot]?.value?.trim().toLowerCase() === name.trim().toLowerCase()))
    if (!given) theirs.items_add = [...(theirs.items_add ?? []), { ...(item ?? { id: name.toLowerCase().replace(/\W+/g, '-'), name }), quantity: count, tags: item?.tags ?? [] }]
  }
}

/** Put right what the telling let go and did not report. Costs nothing unless there is a doubt. Never throws. */
export async function reportSpent(
  campaignId: string, sceneId: string, aiResponse: AIGMResponse,
  actions: Array<{ character_id: string; action_text: string }>, carriers: Carrier[]
): Promise<void> {
  const updates = aiResponse.world_updates
  const list = doubts(actions, carriers, updates)
  if (list.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const gone = await Promise.race([
      askForJson<Gone[]>({
        campaignId, sceneId, purpose: 'spent_items', temperature: 0, maxTokens: 300,
        system: 'You check what a story shows happening to the things people carry. JSON only.',
        prompt: buildSpentPrompt(aiResponse.scene_text, list),
      }, (answer) => readGone(answer, list)),
      new Promise<null>((done) => { timer = setTimeout(() => done(null), PATIENCE_MS) }),
    ])
    if (gone?.length) takeOff(gone, list, carriers, updates)
  } catch (error) {
    console.error('Checking what was spent failed (the sheet stays as told):', error)
  } finally {
    clearTimeout(timer)
  }
}
