// src/lib/game/standing.ts
// Urban Shadows faction standing: a character's social position with each
// faction, -3 (hunted) to +3 (honored). Standing SHIFTS come from scene
// outcomes (AI-reported, server-clamped). Standing WEIGHT is computed at
// roll time against live simulation state: a collapsed faction's regard
// is worthless, a war-weakened one's is worth less. That's the fusion —
// the offscreen tick changes what a player can roll without the tick
// ever writing a standing row.

import { Prisma } from '@prisma/client'
import { band } from '@/lib/game/tick/factionTick'

export const STANDING_MIN = -3
export const STANDING_MAX = 3

// One scene can move a relationship one step. Reputations are earned,
// not swung — same guardrail philosophy as capability growth caps.
export const MAX_SHIFT_PER_SCENE = 1

export interface StandingChange {
  faction_name: string
  delta: number // intended shift; server clamps to ±1 and bounds ±3
  reason: string
}

const STANDING_LABELS: Record<number, string> = {
  [-3]: 'hunted by',
  [-2]: 'hostile with',
  [-1]: 'distrusted by',
  [0]: 'unknown to',
  [1]: 'favored by',
  [2]: 'trusted by',
  [3]: 'honored by',
}

export function standingLabel(value: number): string {
  const clamped = Math.max(STANDING_MIN, Math.min(STANDING_MAX, Math.round(value)))
  return STANDING_LABELS[clamped]
}

/**
 * How much standing actually moves a roll, given the faction's LIVE
 * simulation state:
 *  - inactive (collapsed/absorbed): 0 — dead factions' regard means nothing
 *  - LOW influence (e.g. bled dry by a lost war): capped at ±1
 *  - otherwise: capped at ±2 (full ±3 standing still shows socially, but
 *    mechanical swing stays bounded alongside stat + capability mods)
 */
export function effectiveStandingModifier(
  value: number,
  factionIsActive: boolean,
  factionInfluence: number
): number {
  if (!factionIsActive) return 0
  const cap = band(factionInfluence) === 'LOW' ? 1 : 2
  return Math.max(-cap, Math.min(cap, value))
}

type Db = Prisma.TransactionClient

/**
 * The single writer for standing shifts. Resolves the faction by name
 * (discovered or not — earning a secret society's ire counts even before
 * the party knows its name), clamps the per-scene shift to ±1 and the
 * total to [-3, +3]. Unknown faction names are skipped — standing is
 * always with a real simulated faction, that's the point.
 */
export async function applyStandingChanges(
  db: Db,
  campaignId: string,
  characterId: string,
  characterName: string,
  changes: StandingChange[],
  log: string[] = []
): Promise<string[]> {
  // A faction this same scene spoke for directly is never also moved by
  // hearsay: the scene's own verdict wins.
  const namedInScene = new Set(
    changes.map((c) => c.faction_name?.trim().toLowerCase()).filter((n): n is string => !!n)
  )
  for (const change of changes) {
    const name = change.faction_name?.trim()
    if (!name || !Number.isFinite(change.delta) || change.delta === 0) continue

    const faction = await db.faction.findFirst({
      where: { campaignId, name: { equals: name, mode: 'insensitive' } },
      select: { id: true, name: true },
    })
    if (!faction) {
      console.warn(`  ❓ standing_changes: unknown faction "${name}" — skipped`)
      continue
    }

    const shift = Math.max(-MAX_SHIFT_PER_SCENE, Math.min(MAX_SHIFT_PER_SCENE, Math.round(change.delta)))
    const existing = await db.factionStanding.findUnique({
      where: { characterId_factionId: { characterId, factionId: faction.id } },
    })
    const before = existing?.value ?? 0
    const after = Math.max(STANDING_MIN, Math.min(STANDING_MAX, before + shift))
    if (after === before) continue

    await db.factionStanding.upsert({
      where: { characterId_factionId: { characterId, factionId: faction.id } },
      create: { campaignId, characterId, factionId: faction.id, value: after },
      update: { value: after },
    })
    log.push(`${characterName} is now ${standingLabel(after)} ${faction.name} (${change.reason})`)
    log.push(
      ...(await rippleStanding(db, campaignId, { id: characterId, name: characterName }, faction, before, after, namedInScene))
    )
  }
  return log
}

/**
 * Pure: somebody caught breaking the law pays for it in how its keepers see
 * them, whether or not the storyteller remembered to say so. Whatever the
 * scene itself said of that faction stands.
 */
export function ensureCaughtCosts(
  updates: { pc_changes?: Array<{ character_name_or_id: string; changes: { standing_changes?: StandingChange[] } }> },
  caught: Array<{ characterId: string; characterName: string; lawOf: string }>
): void {
  for (const c of caught) {
    const entries = (updates.pc_changes ??= [])
    const theirs = entries.filter((pc) => [c.characterId, c.characterName].some((ref) => ref.toLowerCase() === pc.character_name_or_id.toLowerCase()))
    const named = theirs.some((pc) => pc.changes?.standing_changes?.some((s) => s.faction_name?.trim().toLowerCase() === c.lawOf.toLowerCase()))
    if (named) continue
    const change: StandingChange = { faction_name: c.lawOf, delta: -1, reason: 'caught breaking their law' }
    if (theirs[0]) theirs[0].changes = { ...theirs[0].changes, standing_changes: [...(theirs[0].changes?.standing_changes ?? []), change] }
    else entries.push({ character_name_or_id: c.characterId, changes: { standing_changes: [change] } })
  }
}

// ---------------------------------------------------------------------------
// Taking sides
// ---------------------------------------------------------------------------

/** Below this a character is known to a faction, not identified with it, so
 *  nobody else has a side to react to. */
export const TAKING_SIDES_THRESHOLD = 2

/** The furthest reputation alone can carry a third party's view. Being
 *  trusted, or hunted, has to be earned with them directly. */
export const HEARSAY_STANDING_LIMIT = 1

/** Pure: the step secondhand word can move a view already at `current`.
 *  Hearsay stops at the limit, but it can still cost a step of a friendship
 *  somebody earned, or ease an enmity. */
export function hearsayStep(direction: number, current: number): number {
  return direction > 0
    ? (current >= HEARSAY_STANDING_LIMIT ? 0 : 1)
    : (current <= -HEARSAY_STANDING_LIMIT ? 0 : -1)
}

/**
 * Pure: how a third faction's view moves when a character's standing with
 * another faction shifts from `before` to `after`. Allies of that faction
 * follow it; rivals go the other way.
 *
 * Only a step AWAY from neutral, into visible allegiance or enmity, counts.
 * Drifting back toward neutral is not taking a side. Returns 0 for no
 * change.
 */
export function decideStandingRipple(
  before: number,
  after: number,
  tie: 'ALLY' | 'RIVAL',
  thirdPartyValue: number
): number {
  if (Math.abs(after) < TAKING_SIDES_THRESHOLD || Math.abs(after) <= Math.abs(before)) return 0
  const direction = Math.sign(after) * (tie === 'ALLY' ? 1 : -1)
  // A friend losing a step is what playing both sides costs.
  return hearsayStep(direction, thirdPartyValue)
}

/** The delegates rippleStanding needs, so questFailure's narrower client fits. */
export interface StandingRippleDb {
  factionTie: { findMany: (args: any) => Promise<any[]> }
  factionStanding: {
    findUnique: (args: any) => Promise<{ value: number } | null>
    upsert: (args: any) => Promise<unknown>
  }
}

/**
 * Tell a faction's allies and rivals whose side a character is on. One hop
 * only: a ripple never sets off another, or one good deed would redraw the
 * whole map.
 */
export async function rippleStanding(
  db: StandingRippleDb,
  campaignId: string,
  character: { id: string; name: string },
  faction: { id: string; name: string },
  before: number,
  after: number,
  exemptNames: ReadonlySet<string> = new Set()
): Promise<string[]> {
  if (Math.abs(after) < TAKING_SIDES_THRESHOLD || Math.abs(after) <= Math.abs(before)) return []

  const side = { select: { id: true, name: true, isActive: true } }
  const ties = await db.factionTie.findMany({
    where: { campaignId, OR: [{ factionAId: faction.id }, { factionBId: faction.id }] },
    select: { type: true, factionA: side, factionB: side },
  })

  const log: string[] = []
  for (const tie of ties) {
    const other = tie.factionA.id === faction.id ? tie.factionB : tie.factionA
    if (!other.isActive || exemptNames.has(other.name.toLowerCase())) continue

    const key = { characterId_factionId: { characterId: character.id, factionId: other.id } }
    const current = (await db.factionStanding.findUnique({ where: key }))?.value ?? 0
    const step = decideStandingRipple(before, after, tie.type, current)
    if (step === 0) continue

    const next = Math.max(STANDING_MIN, Math.min(STANDING_MAX, current + step))
    await db.factionStanding.upsert({
      where: key,
      create: { campaignId, characterId: character.id, factionId: other.id, value: next },
      update: { value: next },
    })
    log.push(
      `${character.name} is now ${standingLabel(next)} ${other.name} (${tie.type === 'ALLY' ? 'an ally' : 'a rival'} of ${faction.name})`
    )
  }
  return log
}

// ---------------------------------------------------------------------------
// Read-side shaping
// ---------------------------------------------------------------------------

export interface StandingRowForDisplay {
  value: number
  faction: { name: string; isActive: boolean; isDiscovered: boolean }
}

export interface StandingSummaryEntry {
  faction: string
  label: string // "honored by", "hostile with", ...
}

/**
 * Diegetic entries for the sheet and prompt. Neutral (0) rows are
 * omitted; standings with inactive factions are omitted too — the world
 * moved on, and showing them would leak that the relationship stopped
 * mattering before the fiction says why. Fog of war: undiscovered
 * factions never render (the character may have earned a secret enemy
 * they don't know about — the AI knows via the roll math, the sheet
 * doesn't).
 */
export function summarizeStandings(rows: StandingRowForDisplay[]): StandingSummaryEntry[] {
  return rows
    .filter(r => r.value !== 0 && r.faction.isActive && r.faction.isDiscovered)
    .sort((a, b) => b.value - a.value)
    .map(r => ({ faction: r.faction.name, label: standingLabel(r.value) }))
}
