// src/lib/game/__tests__/standing.test.ts
// Faction standing: writer clamps/bounds, live-state effective modifier
// (the tick-reaches-the-dice rule), and diegetic shaping.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  applyStandingChanges,
  decideStandingRipple,
  effectiveStandingModifier,
  standingLabel,
  summarizeStandings,
  STANDING_MAX,
} from '../standing'

describe('standingLabel', () => {
  it('maps the -3..+3 range to diegetic labels', () => {
    expect(standingLabel(-3)).toBe('hunted by')
    expect(standingLabel(0)).toBe('unknown to')
    expect(standingLabel(3)).toBe('honored by')
    expect(standingLabel(99)).toBe('honored by') // clamped
  })
})

describe('effectiveStandingModifier — live simulation state', () => {
  it('caps a healthy faction at ±2', () => {
    expect(effectiveStandingModifier(3, true, 70)).toBe(2)
    expect(effectiveStandingModifier(-3, true, 70)).toBe(-2)
    expect(effectiveStandingModifier(1, true, 70)).toBe(1)
  })

  it('caps a LOW-influence (war-weakened) faction at ±1', () => {
    expect(effectiveStandingModifier(3, true, 20)).toBe(1)
    expect(effectiveStandingModifier(-3, true, 20)).toBe(-1)
  })

  it('a collapsed faction is worth nothing', () => {
    expect(effectiveStandingModifier(3, false, 90)).toBe(0)
    expect(effectiveStandingModifier(-3, false, 90)).toBe(0)
  })
})

describe('applyStandingChanges (writer)', () => {
  const makeDb = () => ({
    faction: { findFirst: vi.fn() },
    factionTie: { findMany: vi.fn(async () => [] as any[]) },
    factionStanding: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn(async () => ({})),
    },
  })
  let db: ReturnType<typeof makeDb>
  beforeEach(() => {
    db = makeDb()
  })

  it('creates a standing row clamped to ±1 per scene', async () => {
    db.faction.findFirst.mockResolvedValue({ id: 'f1', name: 'Thieves Guild' })

    const log = await applyStandingChanges(db as any, 'camp1', 'char1', 'Jason', [
      { faction_name: 'Thieves Guild', delta: 3, reason: 'Returned the ledger' },
    ])

    expect(db.factionStanding.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ value: 1 }) })
    )
    expect(log).toEqual(['Jason is now favored by Thieves Guild (Returned the ledger)'])
  })

  it('bounds accumulated standing at +3 and skips no-ops', async () => {
    db.faction.findFirst.mockResolvedValue({ id: 'f1', name: 'Thieves Guild' })
    db.factionStanding.findUnique.mockResolvedValue({ value: STANDING_MAX })

    const log = await applyStandingChanges(db as any, 'camp1', 'char1', 'Jason', [
      { faction_name: 'Thieves Guild', delta: 1, reason: 'More service' },
    ])
    expect(db.factionStanding.upsert).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it('skips unknown factions and zero deltas', async () => {
    db.faction.findFirst.mockResolvedValue(null)
    const log = await applyStandingChanges(db as any, 'camp1', 'char1', 'Jason', [
      { faction_name: 'Nonexistent Order', delta: 1, reason: 'x' },
      { faction_name: 'Thieves Guild', delta: 0, reason: 'x' },
    ])
    expect(db.factionStanding.upsert).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })
})

describe('decideStandingRipple', () => {
  it('ignores a step that does not make a side plain', () => {
    expect(decideStandingRipple(0, 1, 'RIVAL', 0)).toBe(0)
    expect(decideStandingRipple(0, -1, 'ALLY', 0)).toBe(0)
  })

  it('ignores a drift back toward neutral', () => {
    expect(decideStandingRipple(3, 2, 'RIVAL', 0)).toBe(0)
    expect(decideStandingRipple(-3, -2, 'ALLY', 0)).toBe(0)
  })

  it('moves allies with the faction and rivals against it', () => {
    expect(decideStandingRipple(1, 2, 'ALLY', 0)).toBe(1)
    expect(decideStandingRipple(1, 2, 'RIVAL', 0)).toBe(-1)
    expect(decideStandingRipple(-1, -2, 'ALLY', 0)).toBe(-1)
    expect(decideStandingRipple(-1, -2, 'RIVAL', 0)).toBe(1)
  })

  it('stops at what hearsay can do, but an earned friendship can still slip', () => {
    expect(decideStandingRipple(2, 3, 'ALLY', 1)).toBe(0)
    expect(decideStandingRipple(2, 3, 'RIVAL', -1)).toBe(0)
    expect(decideStandingRipple(1, 2, 'RIVAL', 3)).toBe(-1)
  })
})

describe('taking sides (writer)', () => {
  const guild = { id: 'f1', name: 'Thieves Guild', isActive: true }
  const other = (id: string, name: string, isActive = true) => ({ id, name, isActive })
  const makeDb = (ties: any[]) => ({
    faction: { findFirst: vi.fn(async (): Promise<any> => guild) },
    factionTie: { findMany: vi.fn(async () => ties) },
    factionStanding: {
      findUnique: vi.fn(async (args: any) =>
        args.where.characterId_factionId.factionId === 'f1' ? { value: 1 } : null
      ),
      upsert: vi.fn(async (_args: any) => ({})),
    },
  })
  const written = (db: ReturnType<typeof makeDb>) =>
    db.factionStanding.upsert.mock.calls.map(([a]) => [a.create.factionId, a.update.value])
  const help = { faction_name: 'Thieves Guild', delta: 1, reason: 'Saved the vault' }

  it('cools a rival and warms an ally, whichever end of the tie they sit on', async () => {
    const db = makeDb([
      { type: 'RIVAL', factionA: guild, factionB: other('f2', 'City Watch') },
      { type: 'ALLY', factionA: other('f0', 'Smugglers'), factionB: guild },
    ])
    const log = await applyStandingChanges(db as any, 'camp1', 'c1', 'Jason', [help])
    expect(written(db)).toEqual([['f1', 2], ['f2', -1], ['f0', 1]])
    expect(log[1]).toBe('Jason is now distrusted by City Watch (a rival of Thieves Guild)')
  })

  it('leaves out collapsed factions and any the scene spoke for itself', async () => {
    const db = makeDb([
      { type: 'RIVAL', factionA: guild, factionB: other('f2', 'City Watch') },
      { type: 'RIVAL', factionA: guild, factionB: other('f3', 'Fallen Order', false) },
    ])
    await applyStandingChanges(db as any, 'camp1', 'c1', 'Jason', [
      help,
      { faction_name: 'city watch', delta: 0, reason: 'They saw nothing' },
    ])
    expect(written(db)).toEqual([['f1', 2]])
  })
})

describe('summarizeStandings', () => {
  it('filters neutral, inactive, and undiscovered factions', () => {
    const summary = summarizeStandings([
      { value: 2, faction: { name: 'Thieves Guild', isActive: true, isDiscovered: true } },
      { value: 0, faction: { name: 'Merchant League', isActive: true, isDiscovered: true } },
      { value: -3, faction: { name: 'Fallen Order', isActive: false, isDiscovered: true } },
      { value: 3, faction: { name: 'Secret Cabal', isActive: true, isDiscovered: false } },
      { value: -1, faction: { name: 'City Watch', isActive: true, isDiscovered: true } },
    ])
    expect(summary).toEqual([
      { faction: 'Thieves Guild', label: 'trusted by' },
      { faction: 'City Watch', label: 'distrusted by' },
    ])
  })
})
