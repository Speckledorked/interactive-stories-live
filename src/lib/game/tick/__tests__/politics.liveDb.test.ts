// Ruling a faction from the first law to losing it, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run politics.liveDb

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellLeaders } from '@/lib/notifications/leader-notices'
import { applyWorldUpdates } from '../../stateUpdater'
import { RULED, answerMatter, changeLaw, loyaltyOf, ruleSheet } from '../../rule'
import { sceneTurn, simTurn } from '../../turnClock'
import { persistWorldEvents } from '../worldEventLog'
import { TO_ANSWER, tickPolitics } from '../politicsTick'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('ruling a faction (real database)', () => {
  const campaigns: string[] = []
  let userId: string

  beforeAll(async () => {
    vi.spyOn(NotificationService, 'createNotification').mockResolvedValue({} as any)
    userId = (await prisma.user.create({ data: { email: `politics-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Politics Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId } })
    const tick = async (turn: number, dryRun = false) => {
      const { changes } = await tickPolitics({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma } as any)
      if (!dryRun) await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    const until = async (field: string, from: number) => {
      for (let turn = from; turn < from + 300; turn++) if ((await tick(turn)).some((c) => c.field === field)) return turn
      throw new Error(`no ${field}`)
    }
    return {
      campaignId, tick, until,
      npc: (name: string, factionId: string, goals: string, loyalty = 50, data: object = {}) =>
        prisma.nPC.create({ data: { campaignId, name, factionId, goals, factionRole: 'MEMBER', isDiscovered: true, importance: 2, disposition: { loyalty, ambition: 60, selfPreservation: 50 }, ...data } }),
      character: (name: string) => prisma.character.create({ data: { campaignId, userId, name, stats: {} } }),
      faction: (data: object = {}) => prisma.faction.create({ data: { campaignId, name: 'House Vale', isDiscovered: true, resources: 50, stability: 50, ...data } }),
      ruled: (id: string) => prisma.faction.findUniqueOrThrow({ where: { id }, include: RULED }),
      report: (changes: object, present: string[], sceneOrigin = true) => applyWorldUpdates(
        campaignId, { scene_text: '', world_updates: { faction_changes: [{ faction_name_or_id: 'House Vale', changes }] } } as any, sceneTurn(1), sceneOrigin, undefined, [], present
      ),
      event: (type: string) => prisma.worldEvent.findFirst({ where: { campaignId, type }, include: { causes: true }, orderBy: { createdAt: 'desc' } }),
    }
  }
  const loyalty = async (id: string) => loyaltyOf(await prisma.nPC.findUniqueOrThrow({ where: { id } }))

  it('a law works on the faction and its people, and is limited in number and in haste', async () => {
    const w = await world()
    const pc = await w.character('Arden')
    const f = await w.faction({ leaderCharacterId: pc.id })
    const farmer = await w.npc('Farmer', f.id, 'the poor')
    const banker = await w.npc('Banker', f.id, 'gold')
    const rule = { db: prisma as any, turn: 1 }

    await changeLaw(rule, await w.ruled(f.id), 'HEAVY_DUES', true)
    expect([await loyalty(farmer.id), await loyalty(banker.id)]).toEqual([44, 56])
    await expect(changeLaw(rule, await w.ruled(f.id), 'HEAVY_DUES', true)).rejects.toThrow('already')
    await expect(changeLaw(rule, await w.ruled(f.id), 'HEAVY_DUES', false)).rejects.toThrow('too recently')

    await w.tick(2, true)
    expect(await prisma.faction.findUnique({ where: { id: f.id } })).toMatchObject({ resources: 50, stability: 50 })
    await w.tick(2)
    expect(await prisma.faction.findUnique({ where: { id: f.id } })).toMatchObject({ resources: 52, stability: 49 })

    // The opposite law replaces it, and the shock runs the other way.
    const before = await loyalty(farmer.id)
    const changes = await changeLaw({ ...rule, turn: 5 }, await w.ruled(f.id), 'LIGHT_DUES', true)
    expect(changes.map((c) => c.field)).toEqual(['lawRepealed', 'lawEnacted'])
    expect(await loyalty(farmer.id)).toBe(before + 12)
    await changeLaw({ ...rule, turn: 5 }, await w.ruled(f.id), 'CALL_TO_ARMS', true)
    await changeLaw({ ...rule, turn: 5 }, await w.ruled(f.id), 'OPEN_COUNCIL', true)
    await expect(changeLaw({ ...rule, turn: 9 }, await w.ruled(f.id), 'OPEN_BORDERS', true)).rejects.toThrow('One more law')
  })

  it('people ask, the player is told once, and silence counts only after they have played', async () => {
    const w = await world()
    const pc = await w.character('Arden')
    const f = await w.faction({ leaderCharacterId: pc.id })
    const farmer = await w.npc('Farmer', f.id, 'the poor')
    const events = await changeLaw({ db: prisma as any, turn: 1 }, await w.ruled(f.id), 'HEAVY_DUES', true)
    await persistWorldEvents(w.campaignId, simTurn(1), events)

    const asked = await w.until('petition', 2)
    expect(await w.event('faction.petition')).toMatchObject({ newValue: 'HEAVY_DUES', causes: [{}] })
    await tellLeaders(w.campaignId, [])
    await tellLeaders(w.campaignId, [])
    expect(NotificationService.createNotification).toHaveBeenCalledTimes(1)
    expect(NotificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ userId, title: 'Farmer has a request' }))
    const { worldSummary } = await buildWorldSummaryForAI(w.campaignId)
    expect(worldSummary.factions[0]).toMatchObject({ laws: ['Heavy dues'], matter: 'Farmer asks for an end to heavy dues' })

    // The world runs on while nobody plays, and holds nothing against them.
    for (let turn = asked + 1; turn < asked + 30; turn++) expect((await w.tick(turn)).map((c) => c.field)).not.toContain('petitionRefused')
    await prisma.worldMeta.update({ where: { campaignId: w.campaignId }, data: { currentTurnNumber: 10 } })
    const before = await loyalty(farmer.id)
    expect((await w.tick(asked + 30)).map((c) => c.field)).toContain('petitionRefused')
    expect(await loyalty(farmer.id)).toBeLessThan(before - 10)
    expect((await ruleSheet(prisma as any, f.id)).past).toMatchObject([{ text: 'Farmer asked for an end to heavy dues', outcome: 'Never answered' }])
    expect(((await prisma.character.findUniqueOrThrow({ where: { id: pc.id } })).relationships as any)[farmer.id].trust).toBe(-8)
  })

  it('somebody disloyal tries to take over, and wins against a player nobody backs', async () => {
    const w = await world()
    const pc = await w.character('Arden')
    const f = await w.faction({ leaderCharacterId: pc.id, stability: 30 })
    const captain = await w.npc('Captain', f.id, 'war', 10, { importance: 4 })
    await w.npc('Sergeant', f.id, 'war', 20)
    const raised = await w.until('challenge', 1)
    expect((await ruleSheet(prisma as any, f.id)).matter).toMatchObject({ who: 'Captain', sides: { withYou: [], withThem: ['Sergeant'] } })

    // The storyteller cannot answer for a player who is not in the scene.
    await w.report({ matter_answer: 'STEP_DOWN' }, [])
    expect((await w.ruled(f.id)).matters).toHaveLength(1)

    await prisma.worldMeta.update({ where: { campaignId: w.campaignId }, data: { currentTurnNumber: 10 } })
    const changes = await w.tick(raised + TO_ANSWER)
    expect(changes.filter((c) => c.field !== 'stability')).toMatchObject([{ field: 'challengeSettled', newValue: 'OUSTED' }, { field: 'factionRole', newValue: 'LEADER' }])
    expect(await prisma.faction.findUnique({ where: { id: f.id } })).toMatchObject({ leaderCharacterId: null })
    expect(await prisma.nPC.findUnique({ where: { id: captain.id } })).toMatchObject({ factionRole: 'LEADER' })
    expect((await w.event('npc.factionRole'))!.causes).toHaveLength(1)
    vi.mocked(NotificationService.createNotification).mockClear()
    await tellLeaders(w.campaignId, changes)
    expect(NotificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ userId, title: 'You have been thrown out' }))
  })

  it('a challenge can be faced, bought off or cast out', async () => {
    for (const [answer, outcome, stays] of [['FACE', 'HELD', false], ['BUY_OFF', 'BOUGHT_OFF', true], ['CAST_OUT', 'CAST_OUT', false]] as const) {
      const w = await world()
      const pc = await w.character('Arden')
      const f = await w.faction({ leaderCharacterId: pc.id, stability: 70 })
      const rival = await w.npc('Captain', f.id, 'war', 10)
      await w.npc('Steward', f.id, 'the poor', 80)
      await w.until('challenge', 1)
      const ruled = await w.ruled(f.id)
      const changes = await answerMatter({ db: prisma as any, turn: 50 }, ruled, ruled.matters[0], answer)
      expect(changes[0]).toMatchObject({ field: 'challengeSettled', newValue: outcome })
      expect((await prisma.nPC.findUniqueOrThrow({ where: { id: rival.id } })).factionId).toBe(stays ? f.id : null)
      expect((await w.ruled(f.id))).toMatchObject({ leaderCharacterId: pc.id, matters: [] })
    }
  })

  it('NPC leaders govern for themselves, and answer their own people', async () => {
    const w = await world()
    // The dice are seeded from ids, so these are fixed: a random one now and
    // then rolls a house with too quiet a life for what is checked below.
    const id = 'politics-test-self-rule'
    await prisma.faction.deleteMany({ where: { id } })
    const f = await w.faction({ id, resources: 10 })
    await w.npc('Lord', f.id, 'tradition', 60, { id: `${id}-lord`, factionRole: 'LEADER', importance: 4 })
    for (const [name, wants] of [['Farmer', 'the poor'], ['Banker', 'gold'], ['Captain', 'war']]) await w.npc(name, f.id, wants, 45, { id: `${id}-${name}` })
    await w.until('lawEnacted', 1)
    for (let turn = 100; turn < 500; turn++) await w.tick(turn)
    const matters = await prisma.factionMatter.findMany({ where: { factionId: f.id } })
    expect(matters.length).toBeGreaterThan(2)
    expect(matters.filter((m) => m.outcome === null).length).toBeLessThanOrEqual(1)
    expect(matters.some((m) => m.outcome === 'LAPSED')).toBe(false)
    const { stability, resources } = await prisma.faction.findUniqueOrThrow({ where: { id: f.id } })
    expect(Math.min(stability, resources)).toBeGreaterThanOrEqual(10)
    // Nobody is told about somebody else's faction.
    vi.mocked(NotificationService.createNotification).mockClear()
    await tellLeaders(w.campaignId, [])
    expect(NotificationService.createNotification).not.toHaveBeenCalled()
  }, 60_000)

  it('scenes: a leader who is there can rule, and a faction can change hands', async () => {
    const w = await world()
    const [pc, other] = [await w.character('Arden'), await w.character('Bryn')]
    const f = await w.faction()
    const lord = await w.npc('Lord', f.id, 'tradition', 60, { factionRole: 'LEADER' })
    await w.npc('Farmer', f.id, 'the poor')

    // Not theirs to order yet.
    await w.report({ law_changes: [{ law: 'OPEN_COUNCIL', change: 'ENACT' }] }, [pc.id])
    expect((await w.ruled(f.id)).laws).toEqual([])
    await w.report({ new_leader: 'Arden' }, [pc.id], false)
    expect((await w.ruled(f.id)).leaderCharacterId).toBeNull()

    await w.report({ new_leader: 'Arden' }, [pc.id])
    expect((await w.ruled(f.id)).leaderCharacterId).toBe(pc.id)
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: lord.id } })).factionRole).toBe('MEMBER')
    await w.report({ law_changes: [{ law: 'OPEN_COUNCIL', change: 'ENACT' }] }, [pc.id])
    expect((await w.ruled(f.id)).laws).toMatchObject([{ kind: 'OPEN_COUNCIL' }])

    // Nobody takes a player's faction while that player is away.
    await w.report({ new_leader: 'Bryn' }, [other.id])
    expect((await w.ruled(f.id)).leaderCharacterId).toBe(pc.id)
    await w.report({ new_leader: 'Farmer' }, [pc.id, other.id])
    expect((await w.ruled(f.id)).leaderCharacterId).toBeNull()
    expect(await prisma.nPC.findFirst({ where: { factionId: f.id, factionRole: 'LEADER' } })).toMatchObject({ name: 'Farmer' })
  })
})
