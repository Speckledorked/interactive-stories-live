// People dying where nobody is watching, and what follows, against real
// Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run deaths.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { theDead } from '@/lib/ai/theDead'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellOfDeaths } from '@/lib/notifications/death-notices'
import { loadAbsenceJournal } from '../../absenceJournalQuery'
import { hearOfDeaths } from '../../deathNews'
import { simTurn } from '../../turnClock'
import { RESPITE, tickDeaths } from '../deathTick'
import { tickFactionLeadership } from '../leadershipTick'
import { tickInformation } from '../informationTick'
import { tickPledges } from '../pledgeTick'
import { tickQuests } from '../questTick'
import { persistWorldEvents } from '../worldEventLog'
import type { WorldChange } from '../types'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('deaths in the world (real database)', { timeout: 40_000 }, () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')
  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `death-${Date.now()}@test.invalid`, password: 'x' } })).id })
  beforeEach(() => { told.mockReset(); told.mockResolvedValue({} as any) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  /** House Ash and House Thorn at war. Marek leads Thorn's army; Vess is his friend. */
  async function world(over: { marek?: object; playerLeads?: boolean } = {}) {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Death Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10, currentTurnNumber: 5 } })
    const [ford, inn] = await Promise.all(['Ford', 'Inn'].map((name) => prisma.location.create({ data: { campaignId, name, isDiscovered: true } })))
    const hero = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {}, locationId: inn.id } })
    const ash = await prisma.faction.create({ data: { campaignId, name: 'House Ash', isDiscovered: true, leaderCharacterId: over.playerLeads ? hero.id : null } })
    const thorn = await prisma.faction.create({ data: { campaignId, name: 'House Thorn', isDiscovered: true } })
    const marek = await prisma.nPC.create({ data: { campaignId, name: 'Marek', factionId: thorn.id, factionRole: 'LEADER', importance: 4, locationId: ford.id, ...over.marek } })
    const vess = await prisma.nPC.create({ data: { campaignId, name: 'Vess', factionId: thorn.id, importance: 3, locationId: inn.id } })
    const [npcAId, npcBId] = [marek.id, vess.id].sort()
    await prisma.npcTie.create({ data: { campaignId, npcAId, npcBId, type: 'ALLY', since: 1 } })
    const ctx = (turn: number, dryRun = false) => ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma, successionRoughnessByFactionId: new Map() }) as any
    const battle = (turn: number) => persistWorldEvents(campaignId, simTurn(turn), [{
      entityType: 'FACTION', entityId: ash.id, entityName: ash.name, campaignId, field: 'battle', previousValue: '', newValue: 'won',
      reason: 'won', significant: true, importance: 'MAJOR', originLocationId: ford.id, relatedIds: [thorn.id, ford.id],
    }])
    return {
      campaignId, hero, ash, thorn, marek, vess, ford, inn, ctx, battle,
      /**
       * Fight until somebody falls, or for as long as asked. Somebody close to
       * a player dies at half the odds, and the roll hangs on ids that differ
       * every run: 120 battles spared Marek about once in 1,700 runs. 500
       * never will.
       */
      fight: async (from: number, turns = 500): Promise<{ changes: WorldChange[]; turn: number }> => {
        for (let turn = from; turn < from + turns; turn++) {
          await battle(turn - 1)
          const { changes } = await tickDeaths(ctx(turn))
          if (changes.length > 0) { await persistWorldEvents(campaignId, simTurn(turn), changes); return { changes, turn } }
        }
        return { changes: [], turn: from + turns }
      },
      news: async (turn: number) => { await prisma.worldMeta.update({ where: { campaignId }, data: { simulationTurn: turn } }); await tickInformation(ctx(turn)) },
    }
  }

  it('a battle kills somebody in time, for a reason on record, and the world goes on from there', async () => {
    const w = await world({ playerLeads: true })
    const quest = await prisma.quest.create({ data: { campaignId: w.campaignId, name: 'The Ledger', description: 'Find it.', givenBy: 'Marek', givenByNpcId: w.marek.id } })
    const pledge = await prisma.pledge.create({ data: { campaignId: w.campaignId, characterId: w.hero.id, description: 'Keep Marek alive', needsNpcId: w.marek.id, turnMade: 1 } as any })

    const { changes, turn } = await w.fight(11)
    expect(changes).toMatchObject([{ entityId: w.marek.id, field: 'isAlive', newValue: 'deceased', relatedIds: [w.thorn.id, w.hero.id], reason: 'Marek was killed when House Ash beat House Thorn at Ford' }])
    const death = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'npc.isAlive' }, include: { causes: { include: { cause: true } } } })
    expect(death.causes.map((c) => c.cause.type)).toEqual(['faction.battle'])

    // The seat is filled at once, and his friend blames whoever led the other side.
    expect((await tickFactionLeadership(w.ctx(turn))).changes).toMatchObject([{ entityId: w.vess.id, newValue: 'LEADER' }])
    const hero = await prisma.character.findUniqueOrThrow({ where: { id: w.hero.id } })
    expect((hero.relationships as any)[w.vess.id]).toMatchObject({ trust: -20, tension: 20 })

    // Nobody has told Arden, so nothing Arden can see has changed.
    const journal = async () => (await loadAbsenceJournal(w.campaignId, new Date(0), 'PLAYER')).entries.filter((e) => e.targetName === 'Marek')
    await tickQuests(w.ctx(turn)); await tickPledges(w.ctx(turn))
    expect((await prisma.quest.findUniqueOrThrow({ where: { id: quest.id } })).givenBy).toBe('Marek')
    expect((await prisma.pledge.findUniqueOrThrow({ where: { id: pledge.id } })).status).toBe('OPEN')
    expect(await journal()).toEqual([])
    const { worldSummary } = await buildWorldSummaryForAI(w.campaignId)
    expect(worldSummary.npcs.map((n) => n.name)).toEqual(['Vess'])
    expect(worldSummary.the_dead).toEqual(['Marek is dead, and NO PLAYER CHARACTER HERE HAS HEARD. Marek was killed when House Ash beat House Thorn at Ford.'])

    // Then word arrives.
    let now = turn
    while (told.mock.calls.length === 0 && now < turn + 12) { now++; await w.news(now); await tellOfDeaths(w.campaignId, now) }
    expect(told.mock.calls.map(([n]) => [n.title, n.userId])).toEqual([['Marek is dead', userId]])
    await tickQuests(w.ctx(now)); await tickPledges(w.ctx(now))
    expect((await prisma.quest.findUniqueOrThrow({ where: { id: quest.id } }))).toMatchObject({ givenBy: 'Vess', progressLog: expect.stringContaining('Marek is dead') })
    expect((await prisma.pledge.findUniqueOrThrow({ where: { id: pledge.id } }))).toMatchObject({ status: 'FAILED', atFault: true })
    expect(await journal()).toHaveLength(1)
    expect(await theDead(w.campaignId, [w.hero])).toEqual([expect.stringContaining('Known to: Arden.')])
  })

  it('counts being told of it in a scene as hearing', async () => {
    const w = await world()
    const { turn } = await w.fight(11)
    await hearOfDeaths(w.campaignId, simTurn(turn), '"Marek holds the ford," says Vess.', [w.hero.id])
    expect(await theDead(w.campaignId, [w.hero])).toEqual([expect.stringContaining('HAS HEARD')])
    await hearOfDeaths(w.campaignId, simTurn(turn), '"Marek is dead," says Vess.', [w.hero.id])
    expect(await theDead(w.campaignId, [w.hero])).toEqual([expect.stringContaining('Known to: Arden.')])
  })

  it('gives the world a respite afterward', async () => {
    const w = await world()
    const { turn } = await w.fight(11)
    await prisma.nPC.update({ where: { id: w.vess.id }, data: { locationId: w.ford.id } })
    await prisma.character.update({ where: { id: w.hero.id }, data: { locationId: null } })
    expect((await w.fight(turn + 1, RESPITE - 1)).changes).toEqual([])
    expect((await w.fight(turn + RESPITE)).changes).toMatchObject([{ entityId: w.vess.id }])
  })

  it('never takes anybody from the scene being played, or beside a player, or of no account', async () => {
    const inScene = await world()
    await prisma.scene.create({ data: { campaignId: inScene.campaignId, sceneNumber: 1, sceneIntroText: 'Marek leans on the bar and says nothing.' } })
    // Long enough ago that only its being open keeps him safe.
    for (const n of [2, 3, 4]) await prisma.scene.create({ data: { campaignId: inScene.campaignId, sceneNumber: n, sceneIntroText: 'Rain.', status: 'RESOLVED' } })
    expect((await inScene.fight(11, 40)).changes).toEqual([])

    const beside = await world()
    await prisma.character.update({ where: { id: beside.hero.id }, data: { locationId: beside.ford.id } })
    await prisma.nPC.update({ where: { id: beside.vess.id }, data: { locationId: beside.ford.id } })
    expect((await beside.fight(11, 40)).changes).toEqual([])

    const nobody = await world({ marek: { importance: 1 } })
    expect((await nobody.fight(11, 40)).changes).toEqual([])
  })

  it('a leader thrown out can be killed, and their friends lose heart for whoever took the seat', async () => {
    const w = await world()
    let changes: WorldChange[] = []
    let turn = 11
    for (; turn < 60 && changes.length === 0; turn++) {
      const base = { campaignId: w.campaignId, reason: 'x', significant: true, importance: 'MAJOR' as const, previousValue: '' }
      await persistWorldEvents(w.campaignId, simTurn(turn - 1), [
        { ...base, entityType: 'FACTION', entityId: w.thorn.id, entityName: 'House Thorn', field: 'challengeSettled', newValue: 'OUSTED', relatedIds: ['rival'] },
        { ...base, entityType: 'NPC', entityId: 'rival', entityName: 'Rival', field: 'factionRole', newValue: 'LEADER', relatedIds: [w.thorn.id, w.marek.id] },
      ])
      expect((await tickDeaths(w.ctx(turn, true))).changes.length).toBeLessThan(2)
      expect((await prisma.nPC.findUniqueOrThrow({ where: { id: w.marek.id } })).isAlive).toBe(true) // a preview writes nothing
      changes = (await tickDeaths(w.ctx(turn))).changes
    }
    expect(changes).toMatchObject([{ entityId: w.marek.id, reason: 'Marek was killed when House Thorn was taken from them' }])
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: w.vess.id } })).disposition).toMatchObject({ loyalty: 25 })
  })
})
