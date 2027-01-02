// src/lib/game/characterSheet.ts
// What the character route answers with, as the screens read it.

import type { Character } from '@prisma/client'
import type { CharacterCapabilitySummary } from './capabilities'
import type { DebtSummary } from './debts'
import type { PledgeForSheet } from './pledges'
import type { StandingSummaryEntry } from './standing'
import type { StoredStatLabels } from './statLabels'

/** The parts of a campaign a sheet needs to be read in its world's words. */
export interface SheetCampaign {
  universe?: string | null
  advancementTrack?: unknown
  corruptionTheme?: unknown
  harmTheme?: unknown
  statLabels?: StoredStatLabels | null
}

/** Dates arrive as text. */
export type CharacterSheet = Pick<Character, 'id' | 'name' | 'harm'>
  & Partial<Omit<Character, 'id' | 'name' | 'harm' | 'createdAt' | 'updatedAt' | 'portraitRequestedAt'>>
  & {
    portraitRequestedAt?: string | null
    capabilitySummary?: CharacterCapabilitySummary
    debtSummary?: DebtSummary
    promises?: PledgeForSheet[]
    standingSummary?: StandingSummaryEntry[]
    campaign?: SheetCampaign
    /** The owner, or whoever runs the campaign. */
    canEdit?: boolean
    /** Their past has been played on: it grows, and is not rewritten. */
    backstoryAddOnly?: boolean
    /** Their rank is built on one of these and none is written down. Only where it is so, and they may say. */
    rankChoices?: Array<{ id: string; name: string; description: string | null }>
  }

/** Somebody made long ago may have only the name where a whole entry is kept now. */
export function asNamed<T extends { name: string }>(entry: T | string): Partial<T> & { name: string } {
  return typeof entry === 'string' ? ({ name: entry } as Partial<T> & { name: string }) : entry
}
