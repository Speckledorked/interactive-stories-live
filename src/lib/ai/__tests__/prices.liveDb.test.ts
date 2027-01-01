// Prices from real supply, against real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run prices.liveDb

import { describe, it, expect, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { surroundings } from '@/lib/downtime/surroundings'
import { tickLogistics } from '@/lib/game/tick/logisticsTick'
import { persistWorldEvents } from '@/lib/game/tick/worldEventLog'
import { simTurn } from '@/lib/game/turnClock'
import { loadPlacesForPrompt } from '../placesForPrompt'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('prices follow supply (real database)', () => {
  let campaignId = ''
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('rise when the road closes, for as long as it is closed, and everybody is told why', async () => {
    campaignId = (await prisma.campaign.create({ data: { title: 'Prices Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })).id
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 5 } })
    const faction = (name: string) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, resources: 60 } })
    const [ash, thorn] = [await faction('House Ash'), await faction('House Thorn')]
    const place = (name: string, slots: string[]) => prisma.location.create({ data: { campaignId, name, ownerFactionId: ash.id, resourceSlots: slots, isDiscovered: true, weather: 'CLEAR', conditionScore: 65, population: 500 } })
    const [ford, mine] = [await place('Fordwick', ['grain']), await place('Deepmine', ['ore'])]
    await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: mine.id, toLocationId: ford.id, controllingFactionId: ash.id } })
    const hero = { id: 'nobody', name: 'Arden', campaignId, locationId: ford.id }
    const turn = (n: number) => prisma.$transaction((tx) => tickLogistics({ campaignId, turnNumber: simTurn(n), factionCap: 10, npcCap: 10, dryRun: false, db: tx } as any))
    const prices = async () => (await loadPlacesForPrompt(campaignId, await prisma.location.findMany({ where: { campaignId } }), [hero], { worldTurnHours: null }, simTurn(5))).prices.get(ford.id)

    await turn(5)
    expect(await prices()).toBeUndefined()

    const war = await prisma.war.create({ data: { campaignId, name: 'The Mine War', attackerFactionId: thorn.id, defenderFactionId: ash.id, contestedLocationId: mine.id, status: 'ESCALATING', startedTurn: 5 } as any })
    const cut = (await turn(6)).changes.filter((c) => c.field === 'supply')
    expect(cut.map((c) => c.reason)).toEqual(['Goods from Deepmine no longer reach Fordwick because of the fighting'])
    await persistWorldEvents(campaignId, simTurn(6), cut)
    expect(await prisma.worldEvent.findFirst({ where: { campaignId, type: 'location.supply' } })).toMatchObject({ targetId: ford.id, newValue: 'CUT' })
    expect(await prices()).toBe('very short of metal and tools and goods from elsewhere (nothing is getting through from Deepmine): these cost about twice the usual and there is little choice, everything else somewhat over the usual')
    expect((await surroundings(hero)).lines.join()).toContain('Goods and prices here: very short of metal')
    expect((await turn(7)).changes.filter((c) => c.field === 'supply')).toEqual([])

    await prisma.war.update({ where: { id: war.id }, data: { status: 'RESOLVED' } })
    expect((await turn(8)).changes.filter((c) => c.field === 'supply').map((c) => c.reason)).toEqual(['Goods from Deepmine are reaching Fordwick again'])
    expect(await prices()).toBeUndefined()
  })
})
