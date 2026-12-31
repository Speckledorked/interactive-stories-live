// src/lib/downtime/__tests__/ai-downtime-service.test.ts
// getPersonalizedSuggestions used to be a hardcoded list of 10 generic
// activities, ignoring the character entirely. Covers the real
// AI-generated, character-specific replacement and its fallback.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const {
  findUniqueMock, findFirstMock, updateMock, activityCreateMock,
  worldMetaFindUniqueMock, questCreateMock, applyDebtChangesMock,
  activityFindManyMock, activityUpdateMock, activityUpdateManyMock, questFindUniqueMock,
  activityFindFirstMock, activityFindUniqueMock,
  applyDowntimeRewardsMock, parseDowntimeRewardsMock,
} = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  findFirstMock: vi.fn(),
  updateMock: vi.fn(),
  activityCreateMock: vi.fn(),
  worldMetaFindUniqueMock: vi.fn(),
  questCreateMock: vi.fn(),
  applyDebtChangesMock: vi.fn(),
  activityFindManyMock: vi.fn(),
  activityUpdateMock: vi.fn(),
  // #304: the guarded completion write goes through updateMany (scoped to
  // status: 'ACTIVE'), distinct from the plain update used for a
  // non-completing day-progress bump.
  activityUpdateManyMock: vi.fn(),
  questFindUniqueMock: vi.fn(),
  // #211: createDynamicActivity's single-active-downtime pre-check.
  activityFindFirstMock: vi.fn(),
  // #261: generateDynamicOutcomes's own single-activity lookup, distinct
  // from the findMany used by the day-advancement scan above.
  activityFindUniqueMock: vi.fn(),
  applyDowntimeRewardsMock: vi.fn().mockResolvedValue([]),
  parseDowntimeRewardsMock: vi.fn().mockReturnValue({ gold: 0, items: [], standingChanges: [], contacts: [], skipped: [] }),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    character: { findUnique: findUniqueMock, update: updateMock },
    scene: { findFirst: findFirstMock },
    downtimeActivity: {
      create: activityCreateMock, findMany: activityFindManyMock, update: activityUpdateMock,
      updateMany: activityUpdateManyMock, findFirst: activityFindFirstMock, findUnique: activityFindUniqueMock,
    },
    worldMeta: { findUnique: worldMetaFindUniqueMock },
    quest: { create: questCreateMock, findUnique: questFindUniqueMock },
    $transaction: vi.fn(async (fn: any) => fn({})),
  },
}))

// #261: isolates the payer-resolution wiring under test (does
// generateDynamicOutcomes correctly resolve linkedQuestId ->
// givenByFactionId and pass it through?) from the reward-application
// math itself, which downtimeRewards.test.ts already covers directly.
vi.mock('../downtimeRewards', () => ({
  applyDowntimeRewards: applyDowntimeRewardsMock,
  parseDowntimeRewards: parseDowntimeRewardsMock,
}))

vi.mock('@/lib/game/capabilities', () => ({
  summarizeCapabilities: vi.fn().mockReturnValue({ known: [], glimpsed: [], knownDomains: [] }),
}))

vi.mock('@/lib/game/debts', () => ({
  applyDebtChanges: applyDebtChangesMock,
}))

import { AIDrivenDowntimeService } from '../ai-downtime-service'

function mockCompletion(content: object) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }] }),
  })
}

describe('getPersonalizedSuggestions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findFirstMock.mockResolvedValue(null)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('falls back to generic suggestions when the character is missing', async () => {
    findUniqueMock.mockResolvedValue(null)
    const result = await AIDrivenDowntimeService.getPersonalizedSuggestions('missing-id')
    expect(result.length).toBeGreaterThan(0)
    expect(result).toEqual(expect.arrayContaining([expect.any(String)]))
  })

  it('asks the AI for suggestions grounded in this specific character', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    findUniqueMock.mockResolvedValue({
      id: 'char1',
      campaignId: 'camp1',
      name: 'Helios',
      description: 'A newly awakened essence user',
      backstory: 'Grew up an outsider to the Verse',
      personality: 'Cautious',
      goals: 'Find others like him',
      currentLocation: 'The Hollow Bridge',
      resources: { gold: 40 },
      campaign: { universe: 'He Who Fights With Monsters', description: null },
      capabilities: [],
    })
    const fetchSpy = mockCompletion({
      suggestions: [
        'I search the market for essence-attuned trinkets',
        'I ask around about the Hollow Bridge incident',
        'I try meditating to sense my essence again',
        'I look for others who might share my condition',
        'I rest and process what happened last session',
      ],
    })
    vi.stubGlobal('fetch', fetchSpy)

    const result = await AIDrivenDowntimeService.getPersonalizedSuggestions('char1')

    expect(result).toHaveLength(5)
    expect(result[0]).toContain('essence')
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as any).body)
    expect(body.messages[0].content).toContain('Helios')
    expect(body.messages[0].content).toContain('Grew up an outsider')
    expect(body.messages[0].content).toContain('He Who Fights With Monsters')
  })

  it('falls back to generic suggestions when the API call fails', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    findUniqueMock.mockResolvedValue({
      id: 'char1', campaignId: 'camp1', name: 'Helios', resources: {},
      campaign: { universe: 'Test' }, capabilities: [],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))

    const result = await AIDrivenDowntimeService.getPersonalizedSuggestions('char1')
    expect(result.length).toBeGreaterThan(0)
  })

  it('falls back to generic suggestions when fetch throws', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    findUniqueMock.mockResolvedValue({
      id: 'char1', campaignId: 'camp1', name: 'Helios', resources: {},
      campaign: { universe: 'Test' }, capabilities: [],
    })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    const result = await AIDrivenDowntimeService.getPersonalizedSuggestions('char1')
    expect(result.length).toBeGreaterThan(0)
  })
})

describe('createDynamicActivity — gold cost', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // #211: no pre-existing ACTIVE activity, so the single-active-downtime
    // guard lets these tests through to the behavior they actually cover.
    activityFindFirstMock.mockResolvedValue(null)
    activityCreateMock.mockResolvedValue({ id: 'activity1' })
    // generateInitialEvents is a full AI-call pipeline unrelated to what
    // this suite covers (gold charging) — treated as a black box, same
    // pattern used elsewhere in this codebase for sibling subsystems.
    vi.spyOn(AIDrivenDowntimeService as any, 'generateInitialEvents').mockResolvedValue(undefined)
  })

  function stubInterpretation(costs: Record<string, unknown>) {
    return vi.spyOn(AIDrivenDowntimeService, 'interpretDowntimeActivity').mockResolvedValue({
      success: true,
      interpretation: {
        summary: 'Train at the local guild',
        estimatedDuration: 3,
        costs,
        requirements: [],
        skillsInvolved: [],
        riskLevel: 'low',
        potentialOutcomes: [],
        potentialComplications: [],
        isViable: true,
        aiNotes: '',
      },
    } as any)
  }

  it('charges gold and creates the activity when affordable — previously nothing ever deducted it', async () => {
    stubInterpretation({ gold: 20 })
    findUniqueMock.mockResolvedValue({ resources: { gold: 50 } })
    updateMock.mockResolvedValue({})

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I train at the guild')

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'char1' },
      data: { resources: { gold: 30 } },
    })
    expect(activityCreateMock).toHaveBeenCalled()
  })

  it('rejects the activity when the character cannot afford it, without creating it', async () => {
    stubInterpretation({ gold: 100 })
    findUniqueMock.mockResolvedValue({ resources: { gold: 10 } })

    await expect(
      AIDrivenDowntimeService.createDynamicActivity('char1', 'I hire mercenaries')
    ).rejects.toThrow('Not enough gold')

    expect(updateMock).not.toHaveBeenCalled()
    expect(activityCreateMock).not.toHaveBeenCalled()
  })

  it('skips the gold check entirely for free activities', async () => {
    stubInterpretation({ gold: 0 })
    findUniqueMock.mockResolvedValue({ resources: { gold: 0 } })

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I rest at the inn')

    expect(updateMock).not.toHaveBeenCalled()
    expect(activityCreateMock).toHaveBeenCalled()
  })

  it('charges consumed items from inventory', async () => {
    stubInterpretation({ items: [{ name: 'Iron Ore', quantity: 2 }] })
    findUniqueMock.mockResolvedValue({
      resources: {},
      inventory: { items: [{ id: 'i1', name: 'Iron Ore', quantity: 5 }] },
    })
    updateMock.mockResolvedValue({})

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I forge a dagger')

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'char1' },
      data: { inventory: { items: [{ id: 'i1', name: 'Iron Ore', quantity: 3 }] } },
    })
  })

  it('rejects when an item cost is unaffordable, case-insensitively matched, without creating the activity', async () => {
    stubInterpretation({ items: [{ name: 'iron ore', quantity: 10 }] })
    findUniqueMock.mockResolvedValue({
      resources: {},
      inventory: { items: [{ id: 'i1', name: 'Iron Ore', quantity: 2 }] },
    })

    await expect(
      AIDrivenDowntimeService.createDynamicActivity('char1', 'I forge a dagger')
    ).rejects.toThrow('Not enough')

    expect(updateMock).not.toHaveBeenCalled()
    expect(activityCreateMock).not.toHaveBeenCalled()
  })

  it('removes an item entirely once its quantity is fully consumed', async () => {
    stubInterpretation({ items: [{ name: 'Iron Ore', quantity: 5 }] })
    findUniqueMock.mockResolvedValue({
      resources: {},
      inventory: { items: [{ id: 'i1', name: 'Iron Ore', quantity: 5 }] },
    })
    updateMock.mockResolvedValue({})

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I forge a sword')

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'char1' },
      data: { inventory: { items: [] } },
    })
  })

  it('incurs a debt as payment for a favor — never blocked by affordability', async () => {
    stubInterpretation({
      favor: { counterparty_name: 'Lord Kessler', counterparty_type: 'npc', description: 'Vouching for the character' },
    })
    findUniqueMock.mockResolvedValue({ name: 'Helios', campaignId: 'camp1', resources: {} })
    worldMetaFindUniqueMock.mockResolvedValue({ currentTurnNumber: 5 })

    const activity = await AIDrivenDowntimeService.createDynamicActivity('char1', 'I call in a favor for guild access')

    expect(applyDebtChangesMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ campaignId: 'camp1', character: { id: 'char1', name: 'Helios' } }),
      [expect.objectContaining({
        counterparty_name: 'Lord Kessler',
        direction: 'owed_by_character',
        action: 'incur',
      })],
      5,
      0
    )
    expect(activityCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        requirements: expect.arrayContaining([expect.stringContaining('Lord Kessler')]),
      }),
    }))
  })

  it('spawns a real, tracked quest when the activity requires an external mission', async () => {
    stubInterpretation({
      requiresQuest: { name: 'Find the Ashenvale Ore', description: 'Track down rare ore', givenBy: null },
    })
    findUniqueMock.mockResolvedValue({ name: 'Helios', campaignId: 'camp1', resources: {} })
    questCreateMock.mockResolvedValue({ id: 'quest1' })

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I commission a masterwork blade')

    expect(questCreateMock).toHaveBeenCalledWith({
      data: {
        campaignId: 'camp1',
        name: 'Find the Ashenvale Ore',
        description: 'Track down rare ore',
        givenBy: null,
        status: 'ACTIVE',
      },
    })
    expect(activityCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ linkedQuestId: 'quest1' }),
    }))
  })
})

describe('createDynamicActivity — single-active-downtime guard (#211)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    activityCreateMock.mockResolvedValue({ id: 'activity1' })
    vi.spyOn(AIDrivenDowntimeService as any, 'generateInitialEvents').mockResolvedValue(undefined)
  })

  function stubInterpretation() {
    return vi.spyOn(AIDrivenDowntimeService, 'interpretDowntimeActivity').mockResolvedValue({
      success: true,
      interpretation: {
        summary: 'Train at the local guild',
        estimatedDuration: 3,
        costs: {},
        requirements: [],
        skillsInvolved: [],
        riskLevel: 'low',
        potentialOutcomes: [],
        potentialComplications: [],
        isViable: true,
        aiNotes: '',
      },
    } as any)
  }

  it('rejects a new activity when one is already ACTIVE for this character, without spending the AI interpretation call', async () => {
    activityFindFirstMock.mockResolvedValue({ id: 'existing-activity', summary: 'Already brewing potions' })
    const interpretSpy = stubInterpretation()

    await expect(
      AIDrivenDowntimeService.createDynamicActivity('char1', 'I also want to forge a sword')
    ).rejects.toThrow('Already brewing potions')

    expect(interpretSpy).not.toHaveBeenCalled()
    expect(activityCreateMock).not.toHaveBeenCalled()
  })

  it('checks for an existing activity scoped to this exact character', async () => {
    activityFindFirstMock.mockResolvedValue(null)
    stubInterpretation()
    findUniqueMock.mockResolvedValue({ resources: {} })

    await AIDrivenDowntimeService.createDynamicActivity('char1', 'I train with the guild')

    expect(activityFindFirstMock).toHaveBeenCalledWith({
      where: { characterId: 'char1', status: 'ACTIVE' },
      select: { id: true, summary: true },
    })
    expect(activityCreateMock).toHaveBeenCalled()
  })

  it('allows creating a new activity once no ACTIVE one exists for this character', async () => {
    activityFindFirstMock.mockResolvedValue(null)
    stubInterpretation()
    findUniqueMock.mockResolvedValue({ resources: {} })

    const activity = await AIDrivenDowntimeService.createDynamicActivity('char1', 'I train with the guild')

    expect(activity).toEqual({ id: 'activity1' })
    expect(activityCreateMock).toHaveBeenCalled()
  })

  it('surfaces a clear error rather than a raw constraint error when the DB-level race backstop fires', async () => {
    // The rare window between the pre-check above and the create call
    // itself — a real Prisma unique-constraint violation from the partial
    // unique index (see the migration), not a mocked "already exists"
    // pre-check result.
    activityFindFirstMock.mockResolvedValue(null)
    stubInterpretation()
    findUniqueMock.mockResolvedValue({ resources: {} })
    const { Prisma } = await import('@prisma/client')
    activityCreateMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'x' })
    )

    await expect(
      AIDrivenDowntimeService.createDynamicActivity('char1', 'I train with the guild')
    ).rejects.toThrow('already have an active downtime activity')
  })
})

describe('advanceDynamicDowntime — quest-gated activities', () => {
  function baseActivity(overrides: Record<string, unknown> = {}) {
    return {
      id: 'activity1',
      characterId: 'char1',
      summary: 'Commission a masterwork blade',
      description: 'Commission a masterwork blade',
      currentDay: 0,
      estimatedDays: 3,
      linkedQuestId: 'quest1',
      outcomes: { aiInterpretation: { skillsInvolved: [] } },
      events: [],
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    activityUpdateMock.mockResolvedValue({})
    // #304: default to "won the race" — count: 1 — so the existing
    // completion-path tests below don't all need their own mock.
    activityUpdateManyMock.mockResolvedValue({ count: 1 })
    // #312/#327: advanceDynamicDowntime's own isAlive check, the first DB
    // call it makes now.
    findUniqueMock.mockResolvedValue({ isAlive: true })
    // #305: advanceDynamicDowntime now issues a SECOND findMany for its
    // outcome-generation-failure retry pass, after the ACTIVE-activities
    // one every test below sets up. Defaulting to empty here (via
    // mockResolvedValueOnce below, in call order) keeps that second call
    // from picking up whatever the first test's own mockResolvedValue
    // left behind — each test below uses mockResolvedValueOnce for its
    // own ACTIVE-activity list precisely so this default takes over for
    // the retry call that follows it.
    activityFindManyMock.mockResolvedValue([])
    // Event/outcome generation is its own AI pipeline, out of scope for
    // gating logic — stubbed deterministic so day-advancement is testable
    // without a real completion/event roll.
    vi.spyOn(AIDrivenDowntimeService, 'generateDynamicEvent').mockResolvedValue(null)
    vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes').mockResolvedValue({ primaryOutcome: 'Done' } as any)
  })

  it('blocks completion while the linked quest is still active, even once all days have passed', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ currentDay: 3, estimatedDays: 3 })])
    questFindUniqueMock.mockResolvedValue({ status: 'ACTIVE', name: 'Find the Ashenvale Ore' })

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(activityUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) })
    )
    expect(results.some((r: any) => r.completed)).toBe(false)
  })

  it('lets days (and their events) still advance while blocked, capped just short of completion', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ currentDay: 0, estimatedDays: 3 })])
    questFindUniqueMock.mockResolvedValue({ status: 'ACTIVE', name: 'Find the Ashenvale Ore' })

    await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 5)

    expect(activityUpdateMock).toHaveBeenCalledWith({
      where: { id: 'activity1' },
      data: { currentDay: 2 }, // estimatedDays - 1, never reaches 3
    })
  })

  it('completes normally once the linked quest resolves', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ currentDay: 2, estimatedDays: 3 })])
    questFindUniqueMock.mockResolvedValue({ status: 'COMPLETED', name: 'Find the Ashenvale Ore' })

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(activityUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'activity1', status: 'ACTIVE' },
      data: { currentDay: 3, status: 'COMPLETED', completedAt: expect.any(Date) },
    })
    expect(results.some((r: any) => r.completed)).toBe(true)
  })

  it('fails the activity outright when the linked quest fails', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity()])
    questFindUniqueMock.mockResolvedValue({ status: 'FAILED', name: 'Find the Ashenvale Ore' })

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(activityUpdateMock).toHaveBeenCalledWith({
      where: { id: 'activity1' },
      data: { status: 'FAILED', completedAt: expect.any(Date) },
    })
    expect(results[0]).toMatchObject({ completed: true })
    expect(results[0].outcomes.primaryOutcome).toContain('failed')
  })

  it('activities without a linked quest are unaffected', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ linkedQuestId: null, currentDay: 2, estimatedDays: 3 })])

    await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(questFindUniqueMock).not.toHaveBeenCalled()
    expect(activityUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'activity1', status: 'ACTIVE' },
      data: { currentDay: 3, status: 'COMPLETED', completedAt: expect.any(Date) },
    })
  })

  // #304: two concurrent PUT /dynamic-downtime calls for the same final-day
  // activity both read it as ACTIVE before either write commits. Guarded
  // the same way Quest completion (#212) already is: the second call's
  // updateMany affects 0 rows because the first call already flipped the
  // status out from under its WHERE clause.
  it('skips duplicate reward application when a concurrent call already completed the activity', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ linkedQuestId: null, currentDay: 2, estimatedDays: 3 })])
    activityUpdateManyMock.mockResolvedValue({ count: 0 })

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(activityUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'activity1', status: 'ACTIVE' },
      data: { currentDay: 3, status: 'COMPLETED', completedAt: expect.any(Date) },
    })
    expect(AIDrivenDowntimeService.generateDynamicOutcomes).not.toHaveBeenCalled()
    expect(results.some((r: any) => r.completed)).toBe(false)
  })

  it('still applies rewards exactly once when this call wins the completion race', async () => {
    activityFindManyMock.mockResolvedValueOnce([baseActivity({ linkedQuestId: null, currentDay: 2, estimatedDays: 3 })])
    activityUpdateManyMock.mockResolvedValue({ count: 1 })

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(AIDrivenDowntimeService.generateDynamicOutcomes).toHaveBeenCalledTimes(1)
    expect(results.some((r: any) => r.completed)).toBe(true)
  })

  // #312/#327: a character who died elsewhere in the campaign shouldn't
  // have their in-flight downtime activity keep silently advancing/paying
  // out — DowntimeActivity has no relation field to Character (see
  // ai-downtime-service.ts's own comment), so this is checked with an
  // explicit isAlive lookup, not a query-level filter.
  it('does nothing when the character is no longer alive', async () => {
    findUniqueMock.mockResolvedValue({ isAlive: false })
    activityFindManyMock.mockResolvedValue([baseActivity({ currentDay: 2, estimatedDays: 3, linkedQuestId: null })])

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(results).toEqual([])
    expect(activityFindManyMock).not.toHaveBeenCalled()
    expect(activityUpdateMock).not.toHaveBeenCalled()
  })
})

// #261: a downtime activity has no in-fiction payer of its own — UNLESS
// it was spawned via costs.requiresQuest (linkedQuestId), in which case
// the linked quest's own resolved giver faction is a real payer.
// generateDynamicOutcomes resolves that payer and passes it through to
// applyDowntimeRewards; the reward-application/affordability math itself
// is covered directly in downtimeRewards.test.ts.
describe('generateDynamicOutcomes — downtime reward payer resolution (#261)', () => {
  function baseActivityRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'activity1',
      characterId: 'char1',
      summary: 'Commission a masterwork blade',
      description: 'Commission a masterwork blade',
      estimatedDays: 3,
      currentDay: 3,
      linkedQuestId: null,
      events: [],
      ...overrides,
    }
  }

  beforeEach(() => {
    // Both: clearAllMocks resets call history (restoreAllMocks alone does
    // not, for a plain vi.fn()); restoreAllMocks undoes an earlier describe
    // block's vi.spyOn(...).mockResolvedValue() over generateDynamicOutcomes
    // itself, which clearAllMocks alone would leave in place — without it,
    // these tests would call that stub, not the real method under test.
    vi.clearAllMocks()
    vi.restoreAllMocks()
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    worldMetaFindUniqueMock.mockResolvedValue({ currentTurnNumber: 12 })
    activityUpdateMock.mockResolvedValue({})
    findUniqueMock.mockResolvedValue({ campaignId: 'camp1' }) // owner (character) lookup
    vi.stubGlobal('fetch', mockCompletion({ primaryOutcome: 'Done', narrative: 'Done', materialRewards: { goldGained: 100 } }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('resolves the linked quest\'s giver faction and passes it as payerFactionId', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow({ linkedQuestId: 'quest1' }))
    questFindUniqueMock.mockResolvedValue({ givenByFactionId: 'faction1' })

    await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(questFindUniqueMock).toHaveBeenCalledWith({ where: { id: 'quest1' }, select: { givenByFactionId: true } })
    expect(applyDowntimeRewardsMock).toHaveBeenCalledWith(
      expect.anything(), 'camp1', 'char1', 'Commission a masterwork blade',
      expect.anything(), 12, 'faction1'
    )
  })

  it('passes null payerFactionId when the activity has no linked quest', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow({ linkedQuestId: null }))

    await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(questFindUniqueMock).not.toHaveBeenCalled()
    expect(applyDowntimeRewardsMock).toHaveBeenCalledWith(
      expect.anything(), 'camp1', 'char1', 'Commission a masterwork blade',
      expect.anything(), 12, null
    )
  })

  it('passes null payerFactionId when the linked quest never resolved a giver faction', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow({ linkedQuestId: 'quest1' }))
    questFindUniqueMock.mockResolvedValue({ givenByFactionId: null })

    await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(applyDowntimeRewardsMock).toHaveBeenCalledWith(
      expect.anything(), 'camp1', 'char1', 'Commission a masterwork blade',
      expect.anything(), 12, null
    )
  })

  // #305: an AI outage/malformed response used to silently return a
  // fake-success narrative here — the activity had already been committed
  // COMPLETED by the caller, so the player saw success while zero rewards
  // were ever applied, permanently (the reward loop only ever touches
  // status: ACTIVE activities). Now recorded as an auditable, retriable
  // failure instead.
  it('#305: a non-ok completion response is recorded as a failure, not a fake success', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Internal Server Error' }))

    const outcomes = await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(outcomes.primaryOutcome).not.toContain('completed successfully')
    expect(activityUpdateMock).toHaveBeenCalledWith({
      where: { id: 'activity1' },
      data: { outcomeGenerationFailedAt: expect.any(Date) },
    })
    expect(applyDowntimeRewardsMock).not.toHaveBeenCalled()
  })

  it('#305: a malformed/unexpected-shape completion response is recorded as a failure', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow())
    vi.stubGlobal('fetch', mockCompletion({ materialRewards: { goldGained: 100 } })) // no primaryOutcome/narrative

    await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(activityUpdateMock).toHaveBeenCalledWith({
      where: { id: 'activity1' },
      data: { outcomeGenerationFailedAt: expect.any(Date) },
    })
    expect(applyDowntimeRewardsMock).not.toHaveBeenCalled()
  })

  it('#305: a successful completion clears any previously-recorded failure', async () => {
    activityFindUniqueMock.mockResolvedValue(baseActivityRow())
    vi.stubGlobal('fetch', mockCompletion({ primaryOutcome: 'Done', narrative: 'Done' }))

    await AIDrivenDowntimeService.generateDynamicOutcomes('activity1', 'Commission a blade', {})

    expect(activityUpdateMock).toHaveBeenCalledWith({
      where: { id: 'activity1' },
      data: expect.objectContaining({ outcomeGenerationFailedAt: null }),
    })
  })
})

// #305: advanceDynamicDowntime's own retry pass for a COMPLETED activity
// whose outcome generation previously failed — the only path back in,
// since the ACTIVE-only query never sees a COMPLETED row again.
describe('advanceDynamicDowntime — outcome-generation-failure retry (#305)', () => {
  function completedActivity(overrides: Record<string, unknown> = {}) {
    return {
      id: 'activity2',
      characterId: 'char1',
      summary: 'Commission a masterwork blade',
      description: 'Commission a masterwork blade',
      currentDay: 3,
      estimatedDays: 3,
      linkedQuestId: null,
      outcomes: { aiInterpretation: { skillsInvolved: ['smithing'] } },
      events: [],
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    findUniqueMock.mockResolvedValue({ isAlive: true })
    activityFindManyMock.mockResolvedValueOnce([]) // no ACTIVE activities this call
    // #474: the retry pass now claims each row before generating. Winning
    // is the default so the #305 tests below read as they always did.
    activityUpdateManyMock.mockResolvedValue({ count: 1 })
  })

  it('retries a COMPLETED activity carrying a recorded failure, and clears it on success', async () => {
    activityFindManyMock.mockResolvedValueOnce([completedActivity()]) // the retry query
    const generateSpy = vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes')
      .mockResolvedValue({ primaryOutcome: 'Recovered', narrative: 'Recovered' } as any)

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(generateSpy).toHaveBeenCalledWith('activity2', 'Commission a masterwork blade', { skillsInvolved: ['smithing'] })
    expect(results).toEqual([
      expect.objectContaining({ activityId: 'activity2', completed: true, outcomes: { primaryOutcome: 'Recovered', narrative: 'Recovered' } }),
    ])
  })

  it('does not touch anything when no activity has a recorded failure', async () => {
    activityFindManyMock.mockResolvedValueOnce([]) // the retry query finds nothing
    const generateSpy = vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes')

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(generateSpy).not.toHaveBeenCalled()
    expect(results).toEqual([])
  })
})

// #474: the retry path had no race guard at all — the same defect class
// #304 fixed on the completion path, still open here. A plain findMany
// followed by a for-loop is not a claim: two concurrent advances (a
// double-click, two open tabs, a client retry) could both select the same
// COMPLETED row and both run reward generation, double-applying its gold,
// items and skill XP. Unlike most races this one is invisible afterwards —
// a player with twice the gold looks exactly like a player who earned it.
describe('advanceDynamicDowntime — retry double-claim race (#474)', () => {
  function completedActivity(overrides: Record<string, unknown> = {}) {
    return {
      id: 'activity2',
      characterId: 'char1',
      summary: 'Commission a masterwork blade',
      description: 'Commission a masterwork blade',
      currentDay: 3,
      estimatedDays: 3,
      linkedQuestId: null,
      outcomes: { aiInterpretation: {} },
      events: [],
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    findUniqueMock.mockResolvedValue({ isAlive: true })
    activityFindManyMock.mockResolvedValueOnce([]) // no ACTIVE activities
  })

  it('claims each row against the flag it selected on, before generating', async () => {
    activityFindManyMock.mockResolvedValueOnce([completedActivity()])
    activityUpdateManyMock.mockResolvedValue({ count: 1 })
    vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes')
      .mockResolvedValue({ primaryOutcome: 'Recovered', narrative: 'Recovered' } as any)

    await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    // Scoped to outcomeGenerationFailedAt still being set — the same
    // predicate the findMany used, which is what makes clearing it a claim
    // rather than just a cleanup.
    expect(activityUpdateManyMock).toHaveBeenCalledWith({
      where: { id: 'activity2', outcomeGenerationFailedAt: { not: null } },
      data: { outcomeGenerationFailedAt: null },
    })
  })

  it('skips generation entirely when another call won the claim', async () => {
    activityFindManyMock.mockResolvedValueOnce([completedActivity()])
    activityUpdateManyMock.mockResolvedValue({ count: 0 }) // lost the race
    const generateSpy = vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes')

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(generateSpy).not.toHaveBeenCalled()
    // ...and reports nothing, rather than reporting a completion whose
    // rewards this call never applied.
    expect(results).toEqual([])
  })

  it('claims each row independently, so one loser does not block the rest', async () => {
    activityFindManyMock.mockResolvedValueOnce([
      completedActivity({ id: 'lost' }),
      completedActivity({ id: 'won' }),
    ])
    activityUpdateManyMock
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
    const generateSpy = vi.spyOn(AIDrivenDowntimeService, 'generateDynamicOutcomes')
      .mockResolvedValue({ primaryOutcome: 'Recovered', narrative: 'Recovered' } as any)

    const results = await AIDrivenDowntimeService.advanceDynamicDowntime('char1', 1)

    expect(generateSpy).toHaveBeenCalledTimes(1)
    expect(generateSpy).toHaveBeenCalledWith('won', expect.anything(), expect.anything())
    expect(results).toHaveLength(1)
  })
})
