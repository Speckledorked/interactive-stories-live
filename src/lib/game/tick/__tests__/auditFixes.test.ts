import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    faction: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    // #373: faction ties are edge rows now, not a JSON column on Faction.
    factionTie: { findMany: vi.fn(async () => []), upsert: vi.fn(), deleteMany: vi.fn() },
    nPC: { updateMany: vi.fn(), findMany: vi.fn(async () => []) },
    location: { findMany: vi.fn(async () => []), update: vi.fn(), updateMany: vi.fn() },
    warParticipant: { findMany: vi.fn() },
    // #79: tickFactions reads goal-change history for commitment.
    worldEvent: { findMany: vi.fn(async () => []) },
    // #207: tickFactions reads each faction's unresolved-wake count.
    activeWake: { count: vi.fn(async () => 0) },
    // Population flight events feed faction stability (last turn's exodus).
    populationFlightEvent: { findMany: vi.fn(async () => []) },
    // Wars pin rivalries: tickFactionRelationships reads active wars.
    pact: { findMany: () => Promise.resolve([]), findFirst: () => Promise.resolve(null), create: () => Promise.resolve({}) },
    war: { findMany: vi.fn(async () => []) },
    // Defaults strain relationships: tickFactionRelationships reads last
    // turn's DEFAULTED debts.
    factionDebt: { findMany: vi.fn(async () => []) },
    lie: { findMany: vi.fn(async () => []) },
    eventWitness: { findMany: vi.fn(async () => []) },
  },
}))

import { prisma } from '@/lib/prisma'
import { tickFactionRelationships } from '../relationshipTick'
import { tickFactions } from '../factionTick'
import { tickFactionAmbitions } from '../ambitionTick'
import type { TickContext } from '../types'
import { factionTieRows, factionTieTable } from './tieFixtures'
import { simTurn } from '@/lib/game/turnClock'

function baseCtx(overrides: Partial<TickContext> = {}): TickContext {
  return { campaignId: 'campaign-1', turnNumber: simTurn(5), factionCap: 10, npcCap: 20, dryRun: false, db: prisma as any, ...overrides }
}

function makeFaction(id: string, overrides: Record<string, any> = {}) {
  const { ties, ...rest } = overrides
  return {
    id,
    name: id,
    campaignId: 'campaign-1',
    resources: 50,
    stability: 50,
    military: 50,
    goal: 'CONSOLIDATE',
    archetype: 'GENERIC',
    leaderCharacterId: null,
    isActive: true,
    // tickFactions reads the faction's live spawned-clocks (an active
    // ambition clock holds the goal); fixtures carry an empty list.
    spawnedClocks: [],
    ...factionTieRows(id, overrides.ties ?? {}),
    ...rest,
  }
}

describe('tickFactionRelationships (audit fixes)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.factionTie.findMany).mockResolvedValue([] as any)
  })

  it('records a tie against every partner in one tick, each as its own row', async () => {
    // Three EXPAND factions: A becomes rival with BOTH B and C in one tick.
    //
    // This test was written against a real bug: the writer re-spread each
    // faction's fetched JSON map per pair, so the A-C write clobbered A's
    // B entry. #373 made that failure mode unrepresentable rather than
    // merely fixed — a pair IS a row, so two of A's ties cannot occupy the
    // same write. Kept because the behaviour it asserts (every pair
    // recorded) is still the thing that must be true.
    const a = makeFaction('a', { goal: 'EXPAND' })
    const b = makeFaction('b', { goal: 'EXPAND' })
    const c = makeFaction('c', { goal: 'EXPAND' })

    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([a, b, c] as any) // capped active list
      .mockResolvedValueOnce([
        { id: 'a', name: 'a', isActive: true },
        { id: 'b', name: 'b', isActive: true },
        { id: 'c', name: 'c', isActive: true },
      ] as any) // full roster

    await tickFactionRelationships(baseCtx())

    const pairs = vi.mocked(prisma.factionTie.upsert).mock.calls.map((call) => {
      const { factionAId, factionBId } = (call[0] as any).where.factionAId_factionBId
      return `${factionAId}:${factionBId}:${(call[0] as any).create.type}`
    })
    // All three pairs among three EXPAND factions, each exactly once and
    // each canonically ordered.
    expect(pairs.sort()).toEqual(['a:b:RIVAL', 'a:c:RIVAL', 'b:c:RIVAL'])
  })

  it('expires a relationship whose other side has collapsed', async () => {
    const survivor = makeFaction('survivor', { goal: 'DEFEND' })

    vi.mocked(prisma.factionTie.findMany).mockResolvedValue(
      factionTieTable([['survivor', 'fallen', 'RIVAL', 2]]) as any
    )
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([survivor] as any) // capped active list
      .mockResolvedValueOnce([
        { id: 'survivor', name: 'survivor', isActive: true },
        { id: 'fallen', name: 'The Fallen Order', isActive: false },
      ] as any) // full roster including the defunct rival

    const result = await tickFactionRelationships(baseCtx())

    expect(prisma.factionTie.deleteMany).toHaveBeenCalledWith({
      where: { factionAId: 'fallen', factionBId: 'survivor' },
    })
    expect(result.changes.some((c) => c.reason.includes('The Fallen Order'))).toBe(true)
  })

  it('writes nothing on the expiry path when dryRun is true', async () => {
    const survivor = makeFaction('survivor')
    vi.mocked(prisma.factionTie.findMany).mockResolvedValue(
      factionTieTable([['survivor', 'fallen', 'ALLY', 2]]) as any
    )
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([survivor] as any)
      .mockResolvedValueOnce([{ id: 'survivor', name: 'survivor', isActive: true }] as any)

    const result = await tickFactionRelationships(baseCtx({ dryRun: true }))

    expect(prisma.factionTie.deleteMany).not.toHaveBeenCalled()
    expect(prisma.factionTie.upsert).not.toHaveBeenCalled()
    expect(result.changes.length).toBeGreaterThan(0)
  })
})

describe('tickFactions stale-rival guard (audit fix)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reassesses goal ignoring a rival that no longer exists as an active faction', async () => {
    // Strong faction with a stale RIVAL entry pointing at a collapsed
    // faction: with the rival counted it would pick DESTABILIZE_RIVAL;
    // ignoring it, EXPAND (military HIGH + resources HIGH).
    const strong = makeFaction('strong', {
      goal: 'CONSOLIDATE',
      resources: 80,
      stability: 80,
      military: 80,
      ties: { ghost: { type: 'RIVAL', since: 1 } },
    })

    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([strong] as any) // capped main list
      .mockResolvedValueOnce([{ id: 'strong' }] as any) // active ids — 'ghost' absent

    await tickFactions(baseCtx())

    const write = vi.mocked(prisma.faction.update).mock.calls.find((call) => (call[0] as any).where.id === 'strong')
    expect(write).toBeTruthy()
    expect((write![0] as any).data.goal).toBe('EXPAND')
  })
})

describe('tickFactions same-tick absorption (audit fix #199)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not let the absorbing faction\'s own regular-tick write clobber its same-tick absorption transfer', async () => {
    // 'a' collapses this tick and is absorbed by 'b'. 'b' is processed
    // AFTER 'a' in loop order (array order below), so this is exactly the
    // stale-snapshot scenario #199 describes: without the fix, 'b's own
    // regular-tick write (still computed from its pre-loop resources/
    // military) overwrites the transfer that was just written to its row.
    const a = makeFaction('a', { goal: 'EXPAND', resources: 30, stability: 10, military: 20, ties: { b: { type: 'RIVAL', since: 1 } } })
    const b = makeFaction('b', { goal: 'CONSOLIDATE', resources: 50, stability: 80, military: 50 })

    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([a, b] as any) // capped active list, loop order a then b
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }] as any) // active-ids roster

    // Fresh read of the absorber at the moment 'a' collapses — its real
    // current DB state, before 'b's own turn in the loop has run.
    vi.mocked(prisma.faction.findUnique).mockResolvedValueOnce({ id: 'b', isActive: true, resources: 50, military: 50 } as any)
    vi.mocked(prisma.nPC.findMany).mockResolvedValueOnce([] as any)

    await tickFactions(baseCtx())

    // a: EXPAND delta (resources -3, stability -1, military +2) -> next
    // {resources: 27, stability: 9, military: 22}. stability 9 <= the
    // collapse threshold (10), so it collapses. roughness = (10-9)/10 = 0.1;
    // effectiveRate = 0.3 * (1 - 0.1*0.5) = 0.285.
    // transferResources = round(27 * 0.285) = 8; transferMilitary = round(22 * 0.285) = 6.
    const bWrites = vi.mocked(prisma.faction.update).mock.calls.filter((call) => (call[0] as any).where.id === 'b')
    expect(bWrites.length).toBe(2) // the absorption transfer, then b's own regular-tick write

    // The absorption transfer itself: 50+8, 50+6.
    expect(bWrites[0][0] as any).toMatchObject({ data: { resources: 58, military: 56 } })

    // b's own regular-tick write must start from the POST-absorption state
    // (58/56), not the stale pre-loop snapshot (50/50) — CONSOLIDATE adds
    // +1 resources, +0 military: final should be 59/56, never 51/50.
    const finalWrite = bWrites[1][0] as any
    expect(finalWrite.data.resources).toBe(59)
    expect(finalWrite.data.military).toBe(56)
  })
})

describe('tickFactions active-wake mechanical consumer (audit fix #207)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('queries each faction\'s own unresolved-wake count, scoped correctly', async () => {
    const a = makeFaction('a', { stability: 50, resources: 90, military: 90 })
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([a] as any)
      .mockResolvedValueOnce([{ id: 'a' }] as any)
    vi.mocked(prisma.activeWake.count).mockResolvedValueOnce(0)

    await tickFactions(baseCtx())

    expect(prisma.activeWake.count).toHaveBeenCalledWith({
      where: { affectedFactionId: 'a', resolvedAt: null },
    })
  })

  it('redirects a strong faction to DEFEND when its own count crosses the wake-crisis threshold', async () => {
    const a = makeFaction('a', { goal: 'CONSOLIDATE', stability: 50, resources: 90, military: 90 })
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([a] as any)
      .mockResolvedValueOnce([{ id: 'a' }] as any)
    vi.mocked(prisma.activeWake.count).mockResolvedValueOnce(2)

    await tickFactions(baseCtx())

    const write = vi.mocked(prisma.faction.update).mock.calls.find((call) => (call[0] as any).where.id === 'a')
    expect((write![0] as any).data.goal).toBe('DEFEND')
  })
})

describe('tickFactions goal-history lookback is bounded (audit fix #202)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('bounds the goal-change history query by recency and row count rather than fetching the whole campaign history', async () => {
    const a = makeFaction('a')
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce([a] as any)
      .mockResolvedValueOnce([{ id: 'a' }] as any)

    await tickFactions(baseCtx({ turnNumber: simTurn(100) }))

    const call = vi.mocked(prisma.worldEvent.findMany).mock.calls.find(
      (c) => (c[0] as any)?.where?.type === 'faction.goal'
    )
    expect(call).toBeTruthy()
    const args = call![0] as any
    expect(args.where.turnNumber).toEqual({ gte: 100 - 30 }) // GOAL_COMMITMENT_TURNS (3) * 10
    expect(args.take).toBe(500)
  })
})

describe('tickFactions threat decay (sim bite)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Routes the two worldEvent reads tickFactions issues: per-faction
  // goal history ('faction.goal') and the batched decay-window success
  // scan ('faction.ambitionResolved').
  function mockWorldEvents(ambitionSuccessRows: any[]) {
    vi.mocked(prisma.worldEvent.findMany).mockImplementation(((args: any) => {
      if (args?.where?.type === 'faction.ambitionResolved') return ambitionSuccessRows
      return []
    }) as any)
  }

  function mockRoster(factions: any[]) {
    vi.mocked(prisma.faction.findMany)
      .mockResolvedValueOnce(factions as any) // capped active list
      .mockResolvedValueOnce(factions.map((f) => ({ id: f.id })) as any) // full roster
  }

  function threatUpdates() {
    return vi.mocked(prisma.faction.update).mock.calls.filter(
      (c) => (c[0] as any)?.data && 'threatLevel' in (c[0] as any).data
    )
  }

  it('decays a quiet faction one threat level on a decay turn (every 20th)', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    mockRoster([a])
    mockWorldEvents([])

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    expect(threatUpdates()).toEqual([
      [{ where: { id: 'a' }, data: { threatLevel: 2 } }],
    ])
    expect(result.changes).toContainEqual(expect.objectContaining({
      entityType: 'FACTION',
      entityId: 'a',
      field: 'threat',
      previousValue: 3,
      newValue: 2,
      significant: false,
      importance: 'MINOR',
    }))
  })

  it('skips the decay step entirely on a non-decay turn — no success query, no write', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    mockRoster([a])
    mockWorldEvents([])

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(21) }))

    const decayCalls = vi.mocked(prisma.worldEvent.findMany).mock.calls.filter(
      (c) => (c[0] as any)?.where?.type === 'faction.ambitionResolved'
    )
    expect(decayCalls).toHaveLength(0)
    expect(threatUpdates()).toHaveLength(0)
    expect(result.changes.some((c) => c.field === 'threat')).toBe(false)
  })

  it('issues exactly one batched success query for the whole roster, not one per faction', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    const b = makeFaction('b', { threatLevel: 4 })
    mockRoster([a, b])
    mockWorldEvents([])

    await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    const decayCalls = vi.mocked(prisma.worldEvent.findMany).mock.calls.filter(
      (c) => (c[0] as any)?.where?.type === 'faction.ambitionResolved'
    )
    expect(decayCalls).toHaveLength(1)
    expect((decayCalls[0][0] as any).where.targetId).toEqual({ in: ['a', 'b'] })
    expect((decayCalls[0][0] as any).where.newValue).toBe('succeeded')
    expect((decayCalls[0][0] as any).where.turnNumber).toEqual({ gte: 0 }) // turn 20 - 20: exact window boundary
    expect(threatUpdates()).toHaveLength(2)
  })

  it('does not decay a faction with a successful ambition inside the window', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    const b = makeFaction('b', { threatLevel: 3 })
    mockRoster([a, b])
    mockWorldEvents([{ targetId: 'a', turnNumber: 12 }]) // inside turn 20's [0, 20] window

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    expect(threatUpdates()).toEqual([
      [{ where: { id: 'b' }, data: { threatLevel: 2 } }],
    ])
    expect(result.changes.some((c) => c.entityId === 'a' && c.field === 'threat')).toBe(false)
    expect(result.changes.some((c) => c.entityId === 'b' && c.field === 'threat')).toBe(true)
  })

  it('treats a success exactly on the window boundary as recent (gte, not gt)', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    mockRoster([a])
    // Turn 40's window starts at 20 — a success AT turn 20 must block.
    mockWorldEvents([{ targetId: 'a', turnNumber: 20 }])

    await tickFactions(baseCtx({ turnNumber: simTurn(40) }))

    expect(threatUpdates()).toHaveLength(0)
  })

  it('does not decay a faction already at the minimum threat of 1', async () => {
    const a = makeFaction('a', { threatLevel: 1 })
    mockRoster([a])
    mockWorldEvents([])

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    expect(threatUpdates()).toHaveLength(0)
    expect(result.changes.some((c) => c.field === 'threat')).toBe(false)
  })

  it('does not decay a faction that collapsed this tick', async () => {
    const doomed = makeFaction('doomed', { stability: 5, threatLevel: 3 })
    mockRoster([doomed])
    mockWorldEvents([])
    // The collapse's successor-founding path reads the created row's id.
    vi.mocked(prisma.faction.create).mockResolvedValue({ id: 'remnant-1' } as any)

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    expect(result.changes.some((c) => c.field === 'collapsed')).toBe(true)
    expect(threatUpdates()).toHaveLength(0)
    expect(result.changes.some((c) => c.entityId === 'doomed' && c.field === 'threat')).toBe(false)
  })

  it('reports the decay change but writes nothing in dryRun', async () => {
    const a = makeFaction('a', { threatLevel: 3 })
    mockRoster([a])
    mockWorldEvents([])

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20), dryRun: true }))

    expect(prisma.faction.update).not.toHaveBeenCalled()
    expect(result.changes).toContainEqual(expect.objectContaining({
      entityId: 'a',
      field: 'threat',
      previousValue: 3,
      newValue: 2,
    }))
  })

  it('does not write NaN or a decay change for a fixture with no threatLevel on a decay turn', async () => {
    const a = makeFaction('a') // no threatLevel — the validate-on-read guard skips it
    mockRoster([a])
    mockWorldEvents([])

    const result = await tickFactions(baseCtx({ turnNumber: simTurn(20) }))

    expect(threatUpdates()).toHaveLength(0)
    expect(result.changes.some((c) => c.field === 'threat')).toBe(false)
  })
})

describe('tickFactionAmbitions war exclusion (audit fix)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('skips a faction that is fighting in an active war', async () => {
    const warring = makeFaction('warring', {
      goal: 'ENRICH',
      resources: 90, // rich enough that it would otherwise commit
      spawnedClocks: [],
    })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([warring] as any)
    vi.mocked(prisma.warParticipant.findMany).mockResolvedValueOnce([{ factionId: 'warring' }] as any)

    const result = await tickFactionAmbitions(baseCtx())

    expect(result.pendingAmbitions ?? []).toHaveLength(0)
    expect(prisma.faction.update).not.toHaveBeenCalled()
  })

  it('still lets a faction not at war commit to an ambition', async () => {
    const peaceful = makeFaction('peaceful', {
      goal: 'ENRICH',
      resources: 90,
      spawnedClocks: [],
    })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([peaceful] as any)
    vi.mocked(prisma.warParticipant.findMany).mockResolvedValueOnce([] as any)

    const result = await tickFactionAmbitions(baseCtx())

    expect((result.pendingAmbitions ?? []).length).toBe(1)
  })

  it('a low-ambition NPC leader blocks the commitment', async () => {
    const cautious = makeFaction('cautious', {
      goal: 'ENRICH',
      resources: 90, // rich enough that it would otherwise commit
      spawnedClocks: [],
    })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([cautious] as any)
    vi.mocked(prisma.warParticipant.findMany).mockResolvedValueOnce([] as any)
    vi.mocked(prisma.nPC.findMany).mockResolvedValueOnce([
      { factionId: 'cautious', disposition: { selfPreservation: 50, loyalty: 50, ambition: 10 } },
    ] as any)

    const result = await tickFactionAmbitions(baseCtx())

    expect(result.pendingAmbitions ?? []).toHaveLength(0)
  })

  it('a driven NPC leader lets the commitment through', async () => {
    const bold = makeFaction('bold', {
      goal: 'ENRICH',
      resources: 90,
      spawnedClocks: [],
    })
    vi.mocked(prisma.faction.findMany).mockResolvedValueOnce([bold] as any)
    vi.mocked(prisma.warParticipant.findMany).mockResolvedValueOnce([] as any)
    vi.mocked(prisma.nPC.findMany).mockResolvedValueOnce([
      { factionId: 'bold', disposition: { selfPreservation: 50, loyalty: 50, ambition: 90 } },
    ] as any)

    const result = await tickFactionAmbitions(baseCtx())

    expect((result.pendingAmbitions ?? []).length).toBe(1)
  })
})
