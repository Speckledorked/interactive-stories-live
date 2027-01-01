// Laws reaching neighbors and characters, against real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run laws.liveDb

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FactionLawKind } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellOfLaws } from '@/lib/notifications/law-notices'
import { RULED, changeLaw } from '../../rule'
import { simTurn } from '../../turnClock'
import { persistWorldEvents } from '../worldEventLog'
import { tickLogistics } from '../logisticsTick'
import { tickPolitics } from '../politicsTick'
import { SERVICE } from '../levy'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('laws people can feel (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')

  beforeAll(async () => {
    told.mockResolvedValue({} as any)
    userId = (await prisma.user.create({ data: { email: `laws-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  /** Valehold - Ashen Gate - Fordwick, with House Vale at both ends. */
  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Laws Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId } })
    const faction = (name: string, data: object = {}) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, resources: 50, stability: 50, ...data } })
    const [vale, ash] = [await faction('House Vale', { resources: 35 }), await faction('House Ash')]
    const place = (name: string, ownerFactionId: string, resourceSlots: string[] = []) =>
      prisma.location.create({ data: { campaignId, name, ownerFactionId, resourceSlots, isDiscovered: true, population: 200, weather: 'CLEAR', weatherSeverity: 0 } })
    const [hold, gate, ford] = [await place('Valehold', vale.id), await place('Ashen Gate', ash.id), await place('Fordwick', vale.id, ['ORE'])]
    for (const [a, b] of [[hold, gate], [gate, ford]]) {
      const [locationAId, locationBId] = [a.id, b.id].sort()
      await prisma.locationAdjacency.create({ data: { campaignId, locationAId, locationBId } })
    }
    const run = (handler: typeof tickLogistics) => async (turn: number) => {
      const { changes } = await handler({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma } as any)
      await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    return {
      campaignId, vale, ash, gate, trade: run(tickLogistics), politics: run(tickPolitics),
      law: async (factionId: string, kind: FactionLawKind, turnEnacted: number) => {
        const ruled = await prisma.faction.findUniqueOrThrow({ where: { id: factionId }, include: RULED })
        await persistWorldEvents(campaignId, simTurn(turnEnacted), await changeLaw({ db: prisma, turn: turnEnacted } as any, ruled, kind, true))
        return prisma.factionLaw.findFirstOrThrow({ where: { factionId, kind } })
      },
      character: (name: string, locationId: string) => prisma.character.create({ data: { campaignId, userId, name, stats: {}, locationId } }),
      stores: async (id: string) => (await prisma.faction.findUniqueOrThrow({ where: { id } })).resources,
    }
  }

  it('stops the trade across a border that closes, and traces it to the law', async () => {
    const w = await world()
    await w.trade(1)
    expect(await w.stores(w.vale.id)).toBe(37) // the ore got home
    await w.law(w.ash.id, 'CLOSED_BORDERS', 1)
    const news = (await w.trade(2)).filter((c) => c.field === 'borderTrade')
    expect(news.map((c) => [c.entityId, c.newValue]).sort()).toEqual([[w.vale.id, 'CUT'], [w.vale.id, 'HELD']])
    expect(await w.stores(w.vale.id)).toBe(36) // no ore, and less trade
    expect((await w.trade(3)).filter((c) => c.field === 'borderTrade')).toEqual([])
    const cut = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'faction.borderTrade', newValue: 'CUT' }, include: { causes: { include: { cause: true } } } as any })
    expect(JSON.stringify((cut as any).causes)).toContain('faction.lawEnacted')
    for (let turn = 4; turn < 40; turn++) await w.trade(turn)
    expect(await w.stores(w.vale.id)).toBeGreaterThanOrEqual(25)
    // And lets it through again.
    await prisma.factionLaw.updateMany({ where: { factionId: w.ash.id }, data: { turnRepealed: 40 } })
    const before = await w.stores(w.vale.id)
    await w.trade(41)
    expect(await w.stores(w.vale.id)).toBe(before + 2)
  })

  it('calls up whoever is standing there, once, and lets them go when it ends', async () => {
    const w = await world()
    const [stranger, friend] = [await w.character('Arden', w.gate.id), await w.character('Bryn', w.gate.id)]
    const elsewhere = await w.character('Cole', (await prisma.location.findFirstOrThrow({ where: { campaignId: w.campaignId, name: 'Valehold' } })).id)
    await prisma.factionStanding.create({ data: { campaignId: w.campaignId, characterId: friend.id, factionId: w.ash.id, value: 2 } })
    const law = await w.law(w.ash.id, 'CALL_TO_ARMS', 1)
    await w.politics(2)
    await w.politics(3)
    const owed = await prisma.debt.findMany({ where: { characterId: { in: [stranger.id, friend.id, elsewhere.id] } } })
    expect(owed).toMatchObject([{ characterId: stranger.id, counterpartyName: 'House Ash', direction: 'OWED_BY_CHARACTER', description: SERVICE, status: 'OUTSTANDING' }])
    told.mockClear()
    await tellOfLaws(w.campaignId, [])
    await tellOfLaws(w.campaignId, [])
    expect(told).toHaveBeenCalledTimes(1)
    // Served or excused, they are not called again under the same law.
    await prisma.debt.update({ where: { id: owed[0].id }, data: { status: 'RESOLVED' } })
    await w.politics(4)
    expect(await prisma.debt.count({ where: { characterId: stranger.id } })).toBe(1)
    await prisma.debt.update({ where: { id: owed[0].id }, data: { status: 'OUTSTANDING' } })
    await prisma.factionLaw.update({ where: { id: law.id }, data: { turnRepealed: 5 } })
    await w.politics(5)
    expect(await prisma.debt.findUnique({ where: { id: owed[0].id } })).toMatchObject({ status: 'RESOLVED', resolution: 'The call to arms ended' })
  })

  it('tells the storyteller what the law means only where the party stands', async () => {
    const w = await world()
    await w.character('Arden', w.gate.id)
    await w.law(w.ash.id, 'MARTIAL_LAW', 1)
    await w.law(w.vale.id, 'HEAVY_DUES', 1)
    const { worldSummary } = await buildWorldSummaryForAI(w.campaignId)
    const law = Object.fromEntries(worldSummary.locations!.map((l) => [l.name, l.law]))
    expect(law['Ashen Gate']).toMatch(/^Martial law\. There is a curfew/)
    expect(law['Valehold']).toBeUndefined()
  })
})
