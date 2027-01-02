// src/lib/game/harmLimits.ts
//
// How much harm a turn can do. The roll and what it was up against set the
// range before the narrator writes, the narrator picks within it, and anything
// outside is brought back in before it is saved (#638). Armor and weapons come
// after, as ever.

import type { ActionMechanics } from './resolution'
import type { OutcomeBand } from './playStyles'
import { resolveEntityByNameOrId } from './entityResolution'

/** How dangerous whoever or whatever the action is up against is. */
export type Danger = 'light' | 'serious' | 'deadly'

export interface HarmLimits {
  /** What it costs the one acting. */
  least: number
  most: number
  /** The most it does to whoever it is aimed at. */
  deals: number
}

const TAKES: Record<Danger, Record<OutcomeBand, number>> = {
  light: { strongHit: 0, weakHit: 1, miss: 2 },
  serious: { strongHit: 1, weakHit: 2, miss: 3 },
  deadly: { strongHit: 1, weakHit: 3, miss: 5 },
}
// Only a fight has to hurt, and only one against somebody who can hurt back.
const MUST_TAKE: Record<Danger, Record<OutcomeBand, number>> = {
  light: { strongHit: 0, weakHit: 0, miss: 0 },
  serious: { strongHit: 0, weakHit: 0, miss: 1 },
  deadly: { strongHit: 0, weakHit: 1, miss: 2 },
}
const DEALS: Record<Danger, Record<OutcomeBand, number>> = {
  light: { strongHit: 6, weakHit: 4, miss: 1 },
  serious: { strongHit: 4, weakHit: 2, miss: 1 },
  deadly: { strongHit: 3, weakHit: 2, miss: 0 },
}

/** With no roll behind it: a fall, a fire, a blow from nowhere. */
export const UNROLLED_HARM = 3
/** The same for somebody the world turns on, who should not go in one line. */
const UNROLLED_HARM_TO_SOMEBODY_WHO_MATTERS = 4
const WHO_MATTERS = 4

/** Pure. `harder` is for worlds where a fight that goes wrong hurts more. */
export function harmLimits(outcome: OutcomeBand, danger: Danger, violent: boolean, harder = false): HarmLimits {
  const extra = harder && violent && outcome === 'miss' ? 1 : 0
  return {
    least: violent ? MUST_TAKE[danger][outcome] + extra : 0,
    most: TAKES[danger][outcome] + extra,
    deals: DEALS[danger][outcome],
  }
}

interface Named { id: string; name: string }
interface HarmUpdates {
  pc_changes?: Array<{ character_name_or_id: string; changes: { harm_damage?: number } }>
  npc_changes?: Array<{ npc_name_or_id: string; changes?: { harm_damage?: number; harm_damage_dealt_by?: string } }>
}

const find = <T extends Named>(list: T[], ref: string | undefined): T | null => {
  const found = ref ? resolveEntityByNameOrId(list, ref) : null
  return found?.kind === 'found' ? found.entity : null
}

/** Brings what the narrator reported inside what the rolls allow. Changes
 *  `updates`, and returns what it changed in words a player can read. */
export function keepHarmWithinLimits(
  updates: HarmUpdates,
  rolls: ActionMechanics[],
  characters: Named[],
  npcs: Array<Named & { importance?: number }>
): string[] {
  const notes: string[] = []
  const limited = rolls.flatMap((r) => (r.harm ? [{ ...r, harm: r.harm }] : []))

  for (const who of characters) {
    const entries = (updates.pc_changes ?? []).filter((c) => find(characters, c.character_name_or_id)?.id === who.id)
    const told = entries.reduce((sum, c) => sum + Math.max(0, c.changes.harm_damage ?? 0), 0)
    const own = limited.filter((r) => r.characterId === who.id)
    const against = limited.filter((r) => r.characterId !== who.id && r.against === who.name)
    const most = Math.max(...(own.length > 0 ? own.map((r) => r.harm.most) : [UNROLLED_HARM]), ...against.map((r) => r.harm.deals))
    const least = Math.max(0, ...own.map((r) => r.harm.least))

    if (told > most) {
      let left = most
      for (const c of entries) {
        if (!c.changes.harm_damage) continue
        c.changes.harm_damage = Math.min(left, c.changes.harm_damage)
        left -= c.changes.harm_damage
      }
      notes.push(`${who.name} was hurt worse in the telling than it came to. Only part of it counts.`)
    } else if (told < least) {
      const changes = { harm_damage: least - told }
      const first = entries[0]
      if (first) first.changes = { ...first.changes, harm_damage: (first.changes.harm_damage ?? 0) + changes.harm_damage }
      else (updates.pc_changes ??= []).push({ character_name_or_id: who.id, changes })
      notes.push(`${who.name} came off worse than the telling let on. It hurt.`)
    }
  }

  for (const c of updates.npc_changes ?? []) {
    const told = c.changes?.harm_damage ?? 0
    if (!c.changes || told <= 0) continue
    const who = find(npcs, c.npc_name_or_id)
    const aimed = limited.filter((r) => who && r.against === who.name)
    const dealer = find(characters, c.changes.harm_damage_dealt_by)
    const behindIt = aimed.length > 0 ? aimed : limited.filter((r) => r.characterId === dealer?.id)
    const most = behindIt.length > 0
      ? Math.min(6, behindIt.reduce((sum, r) => sum + r.harm.deals, 0))
      : (who?.importance ?? 0) >= WHO_MATTERS ? UNROLLED_HARM_TO_SOMEBODY_WHO_MATTERS : 6
    if (told <= most) continue
    c.changes.harm_damage = most
    notes.push(`${who?.name ?? c.npc_name_or_id} was hurt worse in the telling than it came to. Only part of it counts.`)
  }
  return notes
}
