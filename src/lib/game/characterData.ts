// What a character's JSON columns hold.
//
// The database calls each of these "some JSON". This says what is in them,
// once, for everything that reads or writes a character. Nothing is checked as
// it is read: a field is marked optional where older rows may lack it.
//
// Conditions and knowledge have readers of their own, which also mend older
// shapes: parseHarmState (harm.ts) and parseKnowledgeState (knowledge.ts).

import type { Prisma } from '@prisma/client'
import type { AdvancementLog, Move, Perk, StatUsage } from './advancement'
import type { ConsequenceRecord } from './consequenceRecords'
import type { InventoryItem } from './inventory'
import type { Equipment } from './possessions'
import type { RegardMap } from './regard'

/** `grantedTurn` is when it was given, which is what limits how much is (itemValue.ts). */
export type CarriedItem = InventoryItem & { rarity?: string; grantedTurn?: number; description?: string }

export interface Inventory { items?: CarriedItem[] }

export interface Resources {
  gold?: number
  contacts?: string[]
  reputation?: Record<string, number>
}

export type ConsequenceKey = 'debts' | 'enemies' | 'longTermThreats'

/** Older rows hold plain sentences; normalizeConsequenceList reads either. */
export type Consequences = Partial<Record<ConsequenceKey, Array<ConsequenceRecord | string>>>

export interface CharacterData {
  stats: Record<string, number>
  statUsage: StatUsage
  perks: Perk[]
  moves: Move[]
  advancementLog: AdvancementLog
  inventory: Inventory
  equipment: Equipment
  resources: Resources
  /** By the id of the person they are with. */
  relationships: RegardMap
  consequences: Consequences
  pendingBargain: { offer?: string }
}

/** Null when the character has none yet. */
export function dataOf<K extends keyof CharacterData>(
  character: { [P in K]?: unknown } | null | undefined,
  field: K
): CharacterData[K] | null {
  return (character?.[field] as CharacterData[K] | null | undefined) || null
}

/** For writing one back. */
export const asJson = (value: object): Prisma.InputJsonValue => value as Prisma.InputJsonValue
