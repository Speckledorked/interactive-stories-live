import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    pact: { findMany: () => Promise.resolve([]), findFirst: () => Promise.resolve(null), create: () => Promise.resolve({}) },
    war: { findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    faction: { update: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    location: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    warParticipant: { create: vi.fn(), createMany: vi.fn() },
    supplyRoute: { findMany: vi.fn() },
    // War declarations read NPC leaders (ambition gate) and FactionDebt (defaulted-debt gate).
    nPC: { findMany: vi.fn(async () => []) },
    factionDebt: { findMany: vi.fn(async () => []) },
    eventWitness: { findMany: vi.fn(async () => []) },
  },
}))

import { prisma } from '@/lib/prisma'
import { tickWars } from '../warTick'
import type { TickContext } from '../types'
import { factionTieRows } from './tieFixtures'
import { simTurn } from '@/lib/game/turnClock'

function baseCtx(overrides: Partial<TickContext> = {}): TickContext {
  return { campaignId: 'campaign-1', turnNumber: simTurn(5), factionCap: 10, npcCap: 20, dryRun: false, db: prisma as any, ...overrides }
}

function makeFaction(id: string, overrides: Record<string, any> = {}) {
  const { ties, ...rest } = overrides
  return {
    id,
    name: id,
    resources: 50,
    stability: 50,
    military: 50,
    // #218: matches the schema default so war-outcome influence deltas
    // (see the tests below) start from a known, non-NaN baseline.
    influence: 50,
    isActive: true,
    // #373: ties are edge rows now. `ties` is the readable per-entity map
    // the fixtures used to set; factionTieRows turns it into the two
    // relation arrays a TIE_INCLUDE query produces.
    ...factionTieRows(id, ties ?? {}),
    ...rest,
  }
}

function makeParticipant(warId: string, factionId: string, side: 'ATTACKER' | 'DEFENDER', faction: any) {
  return { id: `${warId}-${factionId}`, warId, factionId, side, joinedTurn: 1, faction }
}

describe('tickWars coalitions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // No new wars declared unless a test explicitly sets these up.
    vi.mocked(prisma.faction.findMany).mockResolvedValue([])
    vi.mocked(prisma.location.findMany).mockResolvedValue([])
    // No supply routes and no locations unless a test sets them up — with
    // zero owned locations the attacker counts as self-sufficient per
    // hasWorkingRoute, so the no-supply attrition stays out of these tests.
    vi.mocked(prisma.supplyRoute.findMany).mockResolvedValue([])
  })

  it('aggregates military across every living participant on a side for momentum', async () => {
    const attackerA = makeFaction('att-a', { military: 40 })
    const attackerB = makeFaction('att-b', { military: 40 }) // coalition partner
    const defender = makeFaction('def-a', { military: 30 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 0,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'att-b', 'ATTACKER', attackerB),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    // Attacker side total = 80, defender side total = 30 — a much bigger
    // edge than either single attacker faction (40) vs defender (30) alone
    // would produce, proving the aggregate (not just the primary) drove it.
    const updateCall = vi.mocked(prisma.war.update).mock.calls.find((c) => (c[0] as any).where.id === 'war-1')
    expect(updateCall).toBeTruthy()
    const newMomentum = (updateCall![0] as any).data.momentum
    expect(newMomentum).toBeGreaterThan(0) // attacker side is stronger in aggregate
  })

  it('applies attrition to every living participant on both sides, not just the primary two', async () => {
    const attackerA = makeFaction('att-a', { military: 40, resources: 50 })
    const attackerB = makeFaction('att-b', { military: 40, resources: 50 })
    const defender = makeFaction('def-a', { military: 40, resources: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 0,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'att-b', 'ATTACKER', attackerB),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    // 3 living participants -> 3 attrition writes, not 2.
    const attritionUpdates = vi.mocked(prisma.faction.update).mock.calls.filter((c) =>
      ['att-a', 'att-b', 'def-a'].includes((c[0] as any).where.id)
    )
    expect(attritionUpdates).toHaveLength(3)
  })

  // The stability hit a losing side takes on a decisive resolution, beyond
  // the attrition it already paid every turn — previously only covered
  // incidentally by tests asserting on other fields of the same tick.
  it('applies a flat -10 stability hit to the losing (defender) side on a decisive attacker win', async () => {
    const attackerA = makeFaction('att-a', { military: 90, stability: 50 })
    const defender = makeFaction('def-a', { military: 10, stability: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      // Edge 80 + momentum 55 mirrors the "writes nothing when dryRun" test
      // below: the swing's floor (variance -10) still pushes momentum to at
      // least 61, so this resolves decisively regardless of the tick's
      // deterministic-but-unpredictable-from-here variance term.
      momentum: 55,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(result.changes.some((c) => c.field === 'warResolved' && c.newValue === 'attacker')).toBe(true)
    const stabilityUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-a' && 'stability' in (c[0] as any).data
    )
    expect(stabilityUpdate).toBeTruthy()
    expect((stabilityUpdate![0] as any).data.stability).toBe(40) // 50 - 10
    // The winning side takes no stability hit.
    const winnerStabilityUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'att-a' && 'stability' in (c[0] as any).data
    )
    expect(winnerStabilityUpdate).toBeFalsy()
  })

  // #218: influence was never written by any tick or consequence path,
  // leaving effectiveStandingModifier's "LOW influence, e.g. bled dry by a
  // lost war" scenario aspirational — a decisive war outcome is now the
  // one place it actually moves.
  it('moves influence alongside stability on a decisive attacker win: loser -8, winner +4', async () => {
    const attackerA = makeFaction('att-a', { military: 90, stability: 50, influence: 50 })
    const defender = makeFaction('def-a', { military: 10, stability: 50, influence: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 55,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    const loserInfluenceUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-a' && 'influence' in (c[0] as any).data
    )
    const winnerInfluenceUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'att-a' && 'influence' in (c[0] as any).data
    )
    expect((loserInfluenceUpdate![0] as any).data.influence).toBe(42) // 50 - 8
    expect((winnerInfluenceUpdate![0] as any).data.influence).toBe(54) // 50 + 4
  })

  it('clamps a losing side\'s influence hit at 0 and a winner\'s gain at 100', async () => {
    const attackerA = makeFaction('att-a', { military: 90, stability: 50, influence: 99 })
    const defender = makeFaction('def-a', { military: 10, stability: 50, influence: 3 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 55,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    const loserInfluenceUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-a' && 'influence' in (c[0] as any).data
    )
    const winnerInfluenceUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'att-a' && 'influence' in (c[0] as any).data
    )
    expect((loserInfluenceUpdate![0] as any).data.influence).toBe(0)
    expect((winnerInfluenceUpdate![0] as any).data.influence).toBe(100)
  })

  it('does not move influence on a stalemate', async () => {
    const attackerA = makeFaction('att-a', { military: 50, stability: 50, influence: 50 })
    const defender = makeFaction('def-a', { military: 50, stability: 50, influence: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 0,
      // Long enough elapsed that decideWarResolution times out to a stalemate
      // regardless of the tick's variance term.
      startedTurn: -50,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(result.changes.some((c) => c.field === 'warResolved' && c.newValue === 'stalemate')).toBe(true)
    const anyInfluenceUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => 'influence' in (c[0] as any).data
    )
    expect(anyInfluenceUpdate).toBeFalsy()
  })

  it('applies the flat -10 stability hit to the losing (attacker) side on a decisive defender win', async () => {
    const attackerA = makeFaction('att-a', { military: 10, stability: 50 })
    const defender = makeFaction('def-a', { military: 90, stability: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: -55, // mirror of the attacker-win case above — guaranteed decisive the same way
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(result.changes.some((c) => c.field === 'warResolved' && c.newValue === 'defender')).toBe(true)
    const stabilityUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'att-a' && 'stability' in (c[0] as any).data
    )
    expect(stabilityUpdate).toBeTruthy()
    expect((stabilityUpdate![0] as any).data.stability).toBe(40) // 50 - 10
  })

  it('applies the stability hit to every faction on a losing coalition, not just the primary', async () => {
    const attackerA = makeFaction('att-a', { military: 90, stability: 50 })
    const defenderA = makeFaction('def-a', { military: 5, stability: 50 })
    const defenderB = makeFaction('def-b', { military: 5, stability: 30 }) // coalition partner, aggregate defender military still 10

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 55,
      startedTurn: 1,
      attacker: attackerA,
      defender: defenderA,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defenderA),
        makeParticipant('war-1', 'def-b', 'DEFENDER', defenderB),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    const defAStability = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-a' && 'stability' in (c[0] as any).data
    )
    const defBStability = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-b' && 'stability' in (c[0] as any).data
    )
    expect((defAStability![0] as any).data.stability).toBe(40) // 50 - 10
    expect((defBStability![0] as any).data.stability).toBe(20) // 30 - 10
  })

  it('clamps the losing side\'s stability hit at 0 rather than going negative', async () => {
    const attackerA = makeFaction('att-a', { military: 90, stability: 50 })
    const defender = makeFaction('def-a', { military: 10, stability: 5 }) // already near the floor

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 55,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    const stabilityUpdate = vi.mocked(prisma.faction.update).mock.calls.find(
      (c) => (c[0] as any).where.id === 'def-a' && 'stability' in (c[0] as any).data
    )
    expect((stabilityUpdate![0] as any).data.stability).toBe(0)
  })

  it('writes nothing when dryRun is true but still reports changes', async () => {
    const attackerA = makeFaction('att-a', { military: 90 })
    const defender = makeFaction('def-a', { military: 10 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 55, // close to decisive, so this tick should resolve
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(3), dryRun: true }))

    expect(prisma.war.update).not.toHaveBeenCalled()
    expect(prisma.faction.update).not.toHaveBeenCalled()
    expect(prisma.location.update).not.toHaveBeenCalled()
    expect(prisma.warParticipant.create).not.toHaveBeenCalled()
    expect(result.changes.length).toBeGreaterThan(0)
  })

  it('ends the war immediately as a stalemate when an entire side has collapsed', async () => {
    const attackerA = makeFaction('att-a', { military: 90, isActive: false }) // collapsed
    const defender = makeFaction('def-a', { military: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: 'loc-1',
      momentum: 0,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.war.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'RESOLVED', outcome: 'stalemate' }) })
    )
    expect(result.changes.some((c) => c.field === 'warEnded')).toBe(true)
    // No attrition/momentum math should have run for an already-decided war.
    expect(prisma.faction.update).not.toHaveBeenCalled()
  })

  // Regression: this path used a bare location.update, which throws P2025 on
  // a missing row. The tick is not transactional, so that took down the whole
  // world turn partway through — after the accumulator had already been reset
  // by worldTurn's atomic claim, so the banked hours were gone and the
  // half-applied state was never retried.
  it('resolves a collapsed-side war without throwing when the contested location is gone', async () => {
    const attackerA = makeFaction('att-a', { military: 90, isActive: false })
    const defender = makeFaction('def-a', { military: 50 })

    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([{
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: 'deleted-loc',
      momentum: 0,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }] as any)
    // updateMany matches zero rows rather than throwing, which is the point.
    vi.mocked(prisma.location.updateMany).mockResolvedValueOnce({ count: 0 } as any)

    await expect(tickWars(baseCtx({ turnNumber: simTurn(2) }))).resolves.toBeDefined()

    expect(prisma.war.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'RESOLVED' }) })
    )
  })

  it('does NOT end the war when a coalition partner collapses but the primary side still has a living member', async () => {
    const attackerA = makeFaction('att-a', { military: 60, isActive: true })
    const attackerB = makeFaction('att-b', { military: 60, isActive: false }) // this partner collapsed
    const defender = makeFaction('def-a', { military: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 0,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'att-b', 'ATTACKER', attackerB),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    // The war continues — only the living attacker-side faction (att-a)
    // pays attrition, the collapsed partner does not.
    const attritionUpdates = vi.mocked(prisma.faction.update).mock.calls.filter((c) => (c[0] as any).where.id === 'att-a')
    expect(attritionUpdates.length).toBeGreaterThan(0)
    const collapsedUpdates = vi.mocked(prisma.faction.update).mock.calls.filter((c) => (c[0] as any).where.id === 'att-b')
    expect(collapsedUpdates).toHaveLength(0)
    // The war itself was not force-ended.
    const endedCall = vi.mocked(prisma.war.update).mock.calls.find(
      (c) => (c[0] as any).data.status === 'RESOLVED' && (c[0] as any).data.outcome === 'stalemate'
    )
    expect(endedCall).toBeFalsy()
  })

  it('gives the contested location only to the primary attacker, not to allies, on a win', async () => {
    const attackerA = makeFaction('att-a', { military: 95 })
    const attackerB = makeFaction('att-b', { military: 95 }) // ally, should NOT get the prize
    const defender = makeFaction('def-a', { military: 5 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: 'loc-1',
      momentum: 50, // + this tick's swing should push it decisive
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'att-b', 'ATTACKER', attackerB),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)
    vi.mocked(prisma.location.findUnique).mockResolvedValueOnce({ id: 'loc-1', name: 'The Keep' } as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    // Aggregate attacker military (95+95=190) vs defender (5) is such a
    // lopsided edge that momentum clamps to the max +20 swing regardless of
    // this tick's deterministic variance, so starting at 50 this resolves
    // decisively in the attacker's favor (>= 60) — not a stalemate.
    expect(result.changes.some((c) => c.field === 'warResolved' && c.newValue === 'attacker')).toBe(true)
    const locationUpdateCall = vi.mocked(prisma.location.update).mock.calls.find((c) => (c[0] as any).where.id === 'loc-1')
    expect(locationUpdateCall).toBeTruthy()
    expect((locationUpdateCall![0] as any).data.ownerFactionId).toBe('att-a')
  })

  // Companion regression to the one above: the findUnique here was only ever
  // read for the location's NAME, so a war whose prize had been deleted still
  // fell through to an update that throws P2025 and killed the turn.
  it('resolves a decisive win without throwing when the contested location is gone', async () => {
    const attackerA = makeFaction('att-a', { military: 95 })
    const defender = makeFaction('def-a', { military: 5 })

    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([{
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: 'deleted-loc',
      momentum: 50,
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }] as any)
    vi.mocked(prisma.location.findUnique).mockResolvedValueOnce(null as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(result.changes.some((c) => c.field === 'warResolved')).toBe(true)
    expect(
      vi.mocked(prisma.location.update).mock.calls.some((c) => (c[0] as any).where.id === 'deleted-loc')
    ).toBe(false)
  })

  it('pulls in an eligible ally as a new WarParticipant', async () => {
    const attackerA = makeFaction('att-a', { military: 50, ties: { 'ally-1': { type: 'ALLY', since: 1 } } })
    const defender = makeFaction('def-a', { military: 50 })
    const ally = makeFaction('ally-1', { military: 80 }) // strong enough to join

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 5, // far from decisive, war continues -> joining pass runs
      startedTurn: 1,
      attacker: attackerA,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)
    vi.mocked(prisma.faction.findMany).mockImplementation(((args: any) => {
      if (args?.where?.id?.in) return Promise.resolve([ally])
      return Promise.resolve([]) // the "declare new wars" candidate list — irrelevant here
    }) as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.warParticipant.create).toHaveBeenCalledWith({
      data: { warId: 'war-1', factionId: 'ally-1', side: 'ATTACKER', joinedTurn: 2 },
    })
    expect(result.changes.some((c) => c.field === 'warJoined' && c.entityId === 'ally-1')).toBe(true)
  })

  it('does not pull in an ally that is already committed to another war', async () => {
    const attackerA = makeFaction('att-a', { military: 50, ties: { 'busy-ally': { type: 'ALLY', since: 1 } } })
    const defenderA = makeFaction('def-a', { military: 50 })
    const busyAlly = makeFaction('busy-ally', { military: 90 })
    const otherOpponent = makeFaction('other-opp', { military: 50 })

    const warOne = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'War One',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 5,
      startedTurn: 1,
      attacker: attackerA,
      defender: defenderA,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attackerA),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defenderA),
      ],
    }
    // busy-ally is already fighting in a second, unrelated war.
    const warTwo = {
      id: 'war-2',
      campaignId: 'campaign-1',
      name: 'War Two',
      attackerFactionId: 'busy-ally',
      defenderFactionId: 'other-opp',
      contestedLocationId: null,
      momentum: 5,
      startedTurn: 1,
      attacker: busyAlly,
      defender: otherOpponent,
      participants: [
        makeParticipant('war-2', 'busy-ally', 'ATTACKER', busyAlly),
        makeParticipant('war-2', 'other-opp', 'DEFENDER', otherOpponent),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([warOne, warTwo] as any)
    // #510: the candidate lookup has to be able to RETURN busy-ally, or
    // this asserts nothing. With the roster-wide beforeEach mock ([]) the
    // coalition pass short-circuits on an empty candidate set and no
    // participant is created whether the gate is there or not — the test
    // passed against a build with the factionIdsAtWar check deleted.
    vi.mocked(prisma.faction.findMany).mockImplementation((async (args: any) =>
      args?.where?.id?.in?.includes('busy-ally')
        ? ([{ id: 'busy-ally', name: 'busy-ally', military: 90, influence: 50 }] as any)
        : ([] as any)) as any
    )

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.warParticipant.create).not.toHaveBeenCalled()
  })

  it('creates WarParticipant rows for both sides when a brand-new war is declared', async () => {
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([]) // no active wars

    const attacker = makeFaction('att-a', { military: 80, ties: { 'def-a': { type: 'RIVAL', since: 1 } } })
    const defender = makeFaction('def-a', { military: 80, ties: { 'att-a': { type: 'RIVAL', since: 1 } } })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([attacker, defender] as any)
    // Persistent (not once): resolveWarProgress reads locations before
    // declareNewWars does, so a once-mock would be consumed by the wrong call.
    vi.mocked(prisma.location.findMany).mockResolvedValue([
      { id: 'loc-1', name: 'The Keep', ownerFactionId: 'def-a', isContested: true },
    ] as any)
    vi.mocked(prisma.war.create).mockResolvedValueOnce({ id: 'new-war-1' } as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.warParticipant.createMany).toHaveBeenCalledWith({
      data: [
        { warId: 'new-war-1', factionId: 'att-a', side: 'ATTACKER', joinedTurn: 2 },
        { warId: 'new-war-1', factionId: 'def-a', side: 'DEFENDER', joinedTurn: 2 },
      ],
    })
  })

  it('does not declare when the would-be attacker\'s NPC leader is dovish (ambition gate wiring)', async () => {
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([]) // no active wars

    const attacker = makeFaction('att-a', { military: 80, ties: { 'def-a': { type: 'RIVAL', since: 1 } } })
    const defender = makeFaction('def-a', { military: 80, ties: { 'att-a': { type: 'RIVAL', since: 1 } } })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([attacker, defender] as any)
    vi.mocked(prisma.location.findMany).mockResolvedValue([
      { id: 'loc-1', name: 'The Keep', ownerFactionId: 'def-a', isContested: true },
    ] as any)
    // Dovish NPC leader for att-a — ambition 10 sits below the 34 gate.
    vi.mocked(prisma.nPC.findMany).mockResolvedValue([
      { factionId: 'att-a', disposition: { selfPreservation: 50, loyalty: 50, ambition: 10 } },
    ] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.war.create).not.toHaveBeenCalled()
  })

  it('does not declare when the would-be attacker is DEFAULTED on its debts (debt gate wiring)', async () => {
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([]) // no active wars

    const attacker = makeFaction('att-a', { military: 80, ties: { 'def-a': { type: 'RIVAL', since: 1 } } })
    const defender = makeFaction('def-a', { military: 80, ties: { 'att-a': { type: 'RIVAL', since: 1 } } })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([attacker, defender] as any)
    vi.mocked(prisma.location.findMany).mockResolvedValue([
      { id: 'loc-1', name: 'The Keep', ownerFactionId: 'def-a', isContested: true },
    ] as any)
    vi.mocked(prisma.factionDebt.findMany).mockResolvedValue([{ debtorFactionId: 'att-a' }] as any)

    await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    expect(prisma.war.create).not.toHaveBeenCalled()
  })

  // The defaulted-debt declaration block is recency-scoped now, not a
  // permanent brand: these pin the handler's mapping from FactionDebt
  // rows (with their turnResolved) to the pure gate's defaultedTurnsAgo.
  describe('defaulted-debt declaration block recency (handler wiring)', () => {
    function mockDeclarationPair() {
      const attacker = makeFaction('att-a', { military: 80, ties: { 'def-a': { type: 'RIVAL', since: 1 } } })
      const defender = makeFaction('def-a', { military: 80, ties: { 'att-a': { type: 'RIVAL', since: 1 } } })
      vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([attacker, defender] as any)
      // Persistent (not once): resolveWarProgress's supply snapshot reads
      // locations before declareNewWars does.
      vi.mocked(prisma.location.findMany).mockResolvedValue([
        { id: 'loc-1', name: 'The Keep', ownerFactionId: 'def-a', isContested: true },
      ] as any)
      // The dovish-leader test above persists an nPC mock that would trip
      // the ambition gate before the defaulted gate is ever reached —
      // these tests need a leaderless (neutral) read.
      vi.mocked(prisma.nPC.findMany).mockResolvedValue([])
    }

    it('still blocks when the DEFAULTED row has a NULL turnResolved (unknown default date = block in force, #418)', async () => {
      vi.mocked(prisma.war.findMany).mockResolvedValue([]) // no active or prior wars
      mockDeclarationPair()
      vi.mocked(prisma.factionDebt.findMany).mockResolvedValue([{ debtorFactionId: 'att-a', turnResolved: null }] as any)

      const result = await tickWars(baseCtx({ turnNumber: simTurn(20) }))

      expect(prisma.war.create).not.toHaveBeenCalled()
      expect(result.changes.some((c) => c.field === 'warDeclared')).toBe(false)
    })

    it('blocks when the most recent default was exactly 15 turns ago', async () => {
      vi.mocked(prisma.war.findMany).mockResolvedValue([])
      mockDeclarationPair()
      vi.mocked(prisma.factionDebt.findMany).mockResolvedValue([{ debtorFactionId: 'att-a', turnResolved: 5 }] as any)

      const result = await tickWars(baseCtx({ turnNumber: simTurn(20) }))

      expect(prisma.war.create).not.toHaveBeenCalled()
      expect(result.changes.some((c) => c.field === 'warDeclared')).toBe(false)
    })

    it('declares once the most recent default is 16 turns old — the stale default is forgiven', async () => {
      vi.mocked(prisma.war.findMany).mockResolvedValue([])
      mockDeclarationPair()
      vi.mocked(prisma.factionDebt.findMany).mockResolvedValue([{ debtorFactionId: 'att-a', turnResolved: 4 }] as any)
      vi.mocked(prisma.war.create).mockResolvedValueOnce({ id: 'new-war-1' } as any)

      const result = await tickWars(baseCtx({ turnNumber: simTurn(20) }))

      expect(prisma.war.create).toHaveBeenCalled()
      expect(result.changes.some((c) => c.field === 'warDeclared' && c.entityId === 'att-a')).toBe(true)
    })

    it('the freshest default sets the clock: a 3-turn-old default blocks even beside a 30-turn-old one', async () => {
      vi.mocked(prisma.war.findMany).mockResolvedValue([])
      mockDeclarationPair()
      vi.mocked(prisma.factionDebt.findMany).mockResolvedValue([
        { debtorFactionId: 'att-a', turnResolved: -10 }, // 30 turns ago: forgiven on its own
        { debtorFactionId: 'att-a', turnResolved: 17 }, // 3 turns ago: still in force
      ] as any)

      const result = await tickWars(baseCtx({ turnNumber: simTurn(20) }))

      expect(prisma.war.create).not.toHaveBeenCalled()
      expect(result.changes.some((c) => c.field === 'warDeclared')).toBe(false)
    })
  })

  // The per-participant attrition writes go out via faction.update with no
  // WorldChange — npcDispositionTick's treasury-collapse classifier reads
  // the faction-event query, so war-driven LOW transitions were invisible
  // to it. One MINOR/insignificant resources change per participant fixes
  // the read without spamming history or rumors.
  it('emits one faction.resources WorldChange per participant for war attrition', async () => {
    const attacker = makeFaction('att-a', { military: 40, resources: 50 })
    const defender = makeFaction('def-a', { military: 40, resources: 50 })

    const war = {
      id: 'war-1',
      campaignId: 'campaign-1',
      name: 'Test War',
      attackerFactionId: 'att-a',
      defenderFactionId: 'def-a',
      contestedLocationId: null,
      momentum: 0,
      startedTurn: 1,
      attacker,
      defender,
      participants: [
        makeParticipant('war-1', 'att-a', 'ATTACKER', attacker),
        makeParticipant('war-1', 'def-a', 'DEFENDER', defender),
      ],
    }
    vi.mocked(prisma.war.findMany).mockResolvedValueOnce([war] as any)

    const result = await tickWars(baseCtx({ turnNumber: simTurn(2) }))

    const resourceChanges = result.changes.filter((c) => c.field === 'resources')
    // One per living participant on each side.
    expect(resourceChanges).toHaveLength(2)
    expect(resourceChanges).toContainEqual(
      expect.objectContaining({
        entityType: 'FACTION',
        entityId: 'att-a',
        entityName: 'att-a',
        campaignId: 'campaign-1',
        field: 'resources',
        previousValue: 50,
        newValue: 47, // base attrition: -3 resources
        reason: 'att-a burns resources sustaining the war effort',
        significant: false,
        importance: 'MINOR',
      })
    )
    expect(resourceChanges).toContainEqual(
      expect.objectContaining({
        entityType: 'FACTION',
        entityId: 'def-a',
        entityName: 'def-a',
        campaignId: 'campaign-1',
        field: 'resources',
        previousValue: 50,
        newValue: 47,
        reason: 'def-a burns resources sustaining the war effort',
        significant: false,
        importance: 'MINOR',
      })
    )
  })
})
