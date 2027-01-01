// src/lib/admin/settingSummaries.ts
//
// One plain sentence per setting, stating its CURRENT VALUE.
//
// These exist so the admin page can be read rather than operated. A
// collapsed setting is only an improvement if its summary answers the
// question the open control would have answered — otherwise collapsing
// just hides things. So each of these names the value and, where it
// matters, its consequence ("costs a call per scene"), not the field.
//
// Pure functions on purpose: this is the text an admin audits a campaign
// by, and it is worth testing directly.

import { playStyleFor } from '@/lib/game/playStyles'
import { timeScaleLabel } from '@/lib/game/timeScale'

/** Shape of the simulation settings the admin page loads. */
export interface SimulationSummaryInput {
  factionCap: number | null
  npcCap: number | null
  defaultFactionCap: number
  defaultNpcCap: number
  worldTurnHours: number | null
  defaultWorldTurnHours: number
  timeScaleHoursPerRealHour: number | null
  mapGenerationEnabled: boolean
  sceneImageGenerationEnabled: boolean
}

/** Rough word count, for describing the size of a block of prose. */
function words(text: string): number {
  const trimmed = text.trim()
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length
}

export function gmInstructionsSummary(prompt: string | null | undefined): string {
  const count = words(prompt || '')
  if (count === 0) return 'Nothing added — MythOS narrates in its own voice'
  return `${count} ${count === 1 ? 'word' : 'words'} of standing direction, applied to every scene`
}

export function worldSeedSummary(seed: string | null | undefined): string {
  const count = words(seed || '')
  if (count === 0) return 'No founding premise recorded'
  // Says when it is read, because the surprising part of this field is
  // that editing it changes nothing already generated.
  return `${count} ${count === 1 ? 'word' : 'words'} — read when generating the world, not each scene`
}

export function moderationSummary(level: string | null | undefined): string {
  if (level === 'strict') return 'Strict — everything the filter flags is blocked, violence included'
  return 'Standard — genre-typical violence allowed, severe content still blocked'
}

export function playStyleSummary(value: string | null | undefined): string {
  const style = playStyleFor(value)
  return `${style.label}. ${style.summary}`
}

export function openingQuestSummary(on: boolean | null | undefined): string {
  return on === false
    ? 'Off. The first scene opens on whatever suits the characters'
    : 'On. Somebody asks for a small favor in the first scene, and doing it teaches the world'
}

export function simulationSummary(settings: SimulationSummaryInput): string {
  const factions = settings.factionCap ?? settings.defaultFactionCap
  const npcs = settings.npcCap ?? settings.defaultNpcCap
  const hours = settings.worldTurnHours ?? settings.defaultWorldTurnHours

  const parts = [
    `${factions} factions and ${npcs} NPCs per world turn`,
    `world advances every ${hours} in-game ${hours === 1 ? 'hour' : 'hours'}`,
    `time between scenes: ${timeScaleLabel(settings.timeScaleHoursPerRealHour).replace(/^.*?: /, '')}`,
  ]

  // The paid toggles are named only when ON. Off is the default and the
  // free case, and listing two "off"s in every summary would bury the
  // one campaign that is quietly paying for both.
  const paid: string[] = []
  if (settings.mapGenerationEnabled) paid.push('battle maps')
  if (settings.sceneImageGenerationEnabled) paid.push('scene illustrations')
  if (paid.length > 0) {
    parts.push(`${paid.join(' and ')} generated per scene — a cost per scene`)
  }

  return parts.join(' · ')
}

/** True when a campaign is paying for at least one per-scene generator. */
export function hasPaidGenerators(settings: SimulationSummaryInput): boolean {
  return settings.mapGenerationEnabled || settings.sceneImageGenerationEnabled
}
