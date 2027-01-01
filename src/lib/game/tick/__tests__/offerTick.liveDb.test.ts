// People asking for help because of what has happened, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run offerTick.liveDb

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { applyQuestChanges } from '@/lib/game/worldUpdaters/quests'
import { tellOfOffers } from '@/lib/notifications/offer-notices'
import { NotificationService } from '@/lib/notifications/notification-service'
import { simTurn } from '@/lib/game/turnClock'
import { tickOffers } from '../offerTick'
import { persistWorldEvents } from '../worldEventLog'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('offers from the world (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `offers-${Date.now()}@test.invalid`, password: 'x' } })).id })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world(resources = 60) {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Offers Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10 } })
    const ash = await prisma.faction.create({ data: { campaignId, name: 'House Ash', isDiscovered: true, resources } })
    const place = (name: string) => prisma.location.create({ data: { campaignId, name, ownerFactionId: ash.id, isDiscovered: true, conditionScore: 65 } })
    const [ford, mine] = [await place('Fordwick'), await place('Deepmine')]
    const road = await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: mine.id, toLocationId: ford.id, isBlockaded: true } })
    const hald = await prisma.nPC.create({ data: { campaignId, name: 'Hald Brenner', isDiscovered: true, importance: 3, locationId: ford.id, factionId: ash.id } })
    const hero = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {}, locationId: ford.id, resources: { gold: 0 } } })
    await persistWorldEvents(campaignId, simTurn(9), [{
      entityType: 'LOCATION', entityId: ford.id, entityName: 'Fordwick', campaignId, field: 'supply', previousValue: 'FLOWING', newValue: 'CUT',
      reason: 'Goods from Deepmine no longer reach Fordwick because of the fighting', relatedIds: [mine.id, road.id], significant: true, importance: 'NORMAL',
    }])
    return {
      campaignId, ash, ford, road, hald, hero,
      turn: (n: number) => prisma.$transaction((tx) => tickOffers({ campaignId, turnNumber: simTurn(n), factionCap: 10, npcCap: 10, dryRun: false, db: tx } as any)),
      quest: () => prisma.quest.findFirst({ where: { campaignId } }),
      say: (changes: object) => prisma.$transaction((tx) => applyQuestChanges(tx, campaignId, 3, [{ name: 'The road from Deepmine', changes } as any])),
    }
  }

  it('asks once, links back to what happened, and tells the players', async () => {
    const w = await world()
    const { changes } = await w.turn(10)
    const quest = (await w.quest())!
    expect(quest).toMatchObject({ status: 'OFFERED', givenBy: 'Hald Brenner', givenByNpcId: w.hald.id, rewardGold: 180, offeredTurn: 10 })
    const event = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'location.supply' } })
    expect(quest.causeEventId).toBe(event.id)
    await persistWorldEvents(w.campaignId, simTurn(10), changes)
    expect(await prisma.worldEventCause.count({ where: { causeId: event.id, event: { type: 'quest.offered' } } })).toBe(1)
    const told = vi.spyOn(NotificationService, 'createNotification').mockResolvedValue({} as any)
    await tellOfOffers(w.campaignId, changes)
    expect(told.mock.calls.map(([n]) => [n.userId, n.title])).toEqual([[userId, 'Hald Brenner is asking for help']])
    told.mockRestore()
    for (const n of [11, 14]) await w.turn(n)
    expect(await prisma.quest.count({ where: { campaignId: w.campaignId } })).toBe(1)
  })

  it('pays out of the stores of the people who asked', async () => {
    const w = await world()
    await w.turn(10)
    await w.say({ status: 'ACTIVE' })
    await w.say({ status: 'COMPLETED', reward_grant: { gold: 180 } })
    expect((await w.quest())!.status).toBe('COMPLETED')
    expect((await prisma.character.findUniqueOrThrow({ where: { id: w.hero.id } })).resources).toMatchObject({ gold: 180 })
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: w.ash.id } })).resources).toBe(58)
  })

  it('owes whoever helped when there is nothing to pay with', async () => {
    const w = await world(10)
    await w.turn(10)
    expect((await w.quest())!.rewardGold).toBeNull()
    await w.say({ status: 'COMPLETED' })
    expect(await prisma.debt.findMany({ where: { characterId: w.hero.id } })).toMatchObject([{ direction: 'OWED_TO_CHARACTER', counterpartyId: w.hald.id, description: 'Helped when they asked: The road from Deepmine' }])
  })

  it('costs nothing to refuse', async () => {
    const w = await world()
    await w.turn(10)
    await w.say({ status: 'ABANDONED' })
    expect((await w.quest())!.status).toBe('LAPSED')
    expect(await prisma.factionStanding.count({ where: { characterId: w.hero.id } })).toBe(0)
    expect((await prisma.character.findUniqueOrThrow({ where: { id: w.hero.id } })).relationships ?? {}).toEqual({})
  })

  it('lapses when the trouble ends or nobody answers, and only tells a party already on the job', async () => {
    const open = (id: string) => prisma.supplyRoute.update({ where: { id }, data: { isBlockaded: false } })
    const a = await world(), b = await world(), c = await world()
    for (const w of [a, b, c]) await w.turn(10)
    await open(a.road.id); await a.turn(11)
    expect(await a.quest()).toMatchObject({ status: 'LAPSED', progressLog: 'The road is open again.' })
    await b.turn(19)
    expect((await b.quest())!.status).toBe('OFFERED')
    await b.turn(20)
    expect((await b.quest())!.status).toBe('LAPSED')
    await c.say({ status: 'ACTIVE' }); await open(c.road.id); await c.turn(11); await c.turn(12)
    expect(await c.quest()).toMatchObject({ status: 'ACTIVE', progressLog: 'The road is open again.' })
  })

  it('is not asked of people they have cause to hate, or who have enough to do', async () => {
    const hated = await world()
    await prisma.factionStanding.create({ data: { campaignId: hated.campaignId, characterId: hated.hero.id, factionId: hated.ash.id, value: -2 } })
    await hated.turn(10)
    expect(await hated.quest()).toBeNull()
    const busy = await world()
    await prisma.quest.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ campaignId: busy.campaignId, name: `Job ${i}`, description: 'x' })) })
    await busy.turn(10)
    expect(await prisma.quest.count({ where: { campaignId: busy.campaignId } })).toBe(5)
  })
})
