// What a persisted roll looks like at the table.
//
// The faces, the modifiers and the band all come from the DiceRoll row
// the engine already wrote. Nothing here draws a number of its own.

import type { ActionMechanics } from './resolution'

export type ShownBand = 'miss' | 'partial' | 'full'

export interface ShownModifier {
  label: string
  value: number
}

export interface ShownRoll {
  id: string
  characterName: string
  kind: 'move' | 'death_save'
  dice: [number, number]
  modifiers: ShownModifier[]
  total: number
  band: ShownBand
  bandLabel: string
  moveName: string | null
}

const BAND: Record<string, { band: ShownBand; bandLabel: string }> = {
  miss: { band: 'miss', bandLabel: 'Miss' },
  weakHit: { band: 'partial', bandLabel: 'Partial success' },
  strongHit: { band: 'full', bandLabel: 'Full success' },
}

export function bandOf(outcome: string): { band: ShownBand; bandLabel: string } {
  return BAND[outcome] ?? BAND.miss
}

function pair(dice: unknown): [number, number] | null {
  if (!Array.isArray(dice) || dice.length < 2) return null
  const a = Number(dice[0])
  const b = Number(dice[1])
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || a > 6 || b < 1 || b > 6) return null
  return [a, b]
}

function signed(n: number, label: string): ShownModifier | null {
  if (!n) return null
  return { label, value: n }
}

function modifiersFromReceipt(m: ActionMechanics): ShownModifier[] {
  const stat = m.statLabel ?? m.statKey
  return [
    signed(m.statMod, stat),
    m.capabilityName ? signed(m.capabilityMod, m.capabilityName) : null,
    m.factionName ? signed(m.standingMod, `standing with ${m.factionName}`) : null,
    m.npcName ? signed(m.relationshipMod, `rapport with ${m.npcName}`) : null,
    m.weatherCondition ? signed(m.weatherMod, m.weatherCondition.toLowerCase()) : null,
    signed(m.reflectedMod, 'what others think'),
    m.debtCounterparty ? signed(m.debtMod, m.debtCounterparty) : null,
    signed(m.conditionStatMod, 'condition'),
    signed(m.contestedMod, 'contested ground'),
    signed(m.siteConditionMod, m.siteConditionMod > 0 ? 'thriving surroundings' : 'ruined surroundings'),
    signed(m.lawMod, 'against the law here'),
    signed(m.zoneMod, 'range'),
    signed(m.harmPenalty, 'impaired'),
    signed(m.corruptionSurgeBonus, 'the bargain'),
    signed(m.signatureMod, m.signatureName ?? 'signature'),
    signed(m.conditionMod, 'condition'),
  ].filter((x): x is ShownModifier => x !== null)
}

function asMechanics(receipt: unknown): ActionMechanics | null {
  if (!receipt || typeof receipt !== 'object') return null
  const m = receipt as Partial<ActionMechanics>
  if (!pair(m.dice) || typeof m.total !== 'number' || typeof m.outcome !== 'string') return null
  return m as ActionMechanics
}

function asDeathSave(receipt: unknown): { characterName: string; dice: [number, number]; help: number; helpers: string[]; total: number } | null {
  if (!receipt || typeof receipt !== 'object') return null
  const s = receipt as { characterName?: unknown; dice?: unknown; help?: unknown; helpers?: unknown; total?: unknown }
  const dice = pair(s.dice)
  if (!dice || typeof s.characterName !== 'string' || typeof s.total !== 'number') return null
  return {
    characterName: s.characterName,
    dice,
    help: typeof s.help === 'number' ? s.help : 0,
    helpers: Array.isArray(s.helpers) ? s.helpers.filter((h): h is string => typeof h === 'string') : [],
    total: s.total,
  }
}

/** Turn one persisted DiceRoll into what the table may see. */
export function showPersistedRoll(row: {
  id: string
  rollType: string
  dice: number[]
  modifier: number
  total: number
  outcome: string
  receipt: unknown
  description: string | null
  characterName?: string | null
}): ShownRoll | null {
  if (row.rollType === 'death_save') {
    const save = asDeathSave(row.receipt)
    const dice = save?.dice ?? pair(row.dice)
    if (!dice) return null
    const total = save?.total ?? row.total
    const outcome = total >= 10 ? 'strongHit' : total >= 7 ? 'weakHit' : 'miss'
    const { band } = bandOf(outcome)
    const help = save?.help ?? row.modifier
    return {
      id: row.id,
      characterName: save?.characterName ?? row.characterName ?? 'Someone',
      kind: 'death_save',
      dice,
      modifiers: help ? [{ label: save?.helpers.length ? `help from ${save.helpers.join(', ')}` : 'help', value: help }] : [],
      total,
      band,
      bandLabel: band === 'full' ? 'Came through' : band === 'partial' ? 'Barely held on' : 'Slipping',
      moveName: null,
    }
  }

  const receipt = asMechanics(row.receipt)
  const dice = receipt?.dice ?? pair(row.dice)
  if (!dice) return null
  const outcome = receipt?.outcome ?? row.outcome
  const { band, bandLabel } = bandOf(outcome)
  const modifiers = receipt
    ? modifiersFromReceipt(receipt)
    : (row.modifier ? [{ label: 'modifier', value: row.modifier }] : [])
  return {
    id: row.id,
    characterName: receipt?.characterName ?? row.characterName ?? 'Someone',
    kind: 'move',
    dice,
    modifiers,
    total: receipt?.total ?? row.total,
    band,
    bandLabel,
    moveName: receipt?.moveName ?? null,
  }
}
