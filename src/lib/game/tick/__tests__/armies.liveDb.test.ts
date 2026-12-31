// A war from the first march to the last, and the map of it, against real
// Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run armies.liveDb

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { buildUserPrompt } from '@/lib/ai/scenePrompt'
import { simTurn } from '../../turnClock'
import { worldMapFor } from '../../worldMap/view'
import { persistWorldEvents } from '../worldEventLog'
import { tickArmies } from '../armyTick'
import { tickWars } from '../warTick'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('armies and the map (real database)', () => {
  let campaignId: string
  const ids: Record<string, string> = {}
  const ctx = (turn: number, dryRun = false) => ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma }) as const
  const place = async (name: string, over: object = {}) =>
    (ids[name] = (await prisma.location.create({ data: { campaignId, name, isDiscovered: true, ...over } })).id)
  const road = (a: string, b: string, distance: number) => {
    const [locationAId, locationBId] = [ids[a], ids[b]].sort()
    return prisma.locationAdjacency.create({ data: { campaignId, locationAId, locationBId, distance } })
  }
  const turn = async (n: number) => {
    const { changes } = await tickArmies(ctx(n))
    await persistWorldEvents(campaignId, simTurn(n), changes)
    return changes.map((c) => `${c.field}:${c.entityName}`)
  }

  beforeEach(async () => {
    campaignId = (await prisma.campaign.create({ data: { title: 'Army Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })).id
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 3 } })
    for (const name of ['Vale', 'Ash']) {
      ids[name] = (await prisma.faction.create({ data: { campaignId, name, military: 70, isDiscovered: true } })).id
    }
    await place('Valehold', { ownerFactionId: ids.Vale, population: 900 })
    await place('Millford', { ownerFactionId: ids.Vale, population: 50 })
    await place('Ford')
    await place('Gate', { ownerFactionId: ids.Ash, isContested: true, population: 100 })
    await road('Valehold', 'Ford', 2)
    await road('Ford', 'Gate', 1)
    await road('Valehold', 'Millford', 1)
    ids.war = (await prisma.war.create({
      data: {
        campaignId, name: 'The Gate War', attackerFactionId: ids.Vale, defenderFactionId: ids.Ash, contestedLocationId: ids.Gate, startedTurn: 3,
        participants: { create: [{ factionId: ids.Vale, side: 'ATTACKER', joinedTurn: 3 }, { factionId: ids.Ash, side: 'DEFENDER', joinedTurn: 3 }] },
      },
    })).id
  })
  afterEach(() => prisma.campaign.delete({ where: { id: campaignId } }))
  afterAll(() => prisma.$disconnect())

  it('musters, marches, fights, goes home and stands down', async () => {
    await tickArmies(ctx(4, true))
    expect(await prisma.army.count({ where: { campaignId } })).toBe(0)

    // The defender is already standing on the ground being fought over.
    expect((await turn(4)).sort()).toEqual(['armyRaised:Ash', 'armyRaised:Vale'])
    const vale = () => prisma.army.findUniqueOrThrow({ where: { factionId: ids.Vale } })
    expect(await vale()).toMatchObject({ locationId: ids.Valehold, turnArrived: null })

    // Half strength until it gets there, so Ash has the better of it.
    await tickWars(ctx(4))
    const early = (await prisma.war.findUniqueOrThrow({ where: { id: ids.war } })).momentum
    await prisma.war.update({ where: { id: ids.war }, data: { momentum: 0 } })
    await prisma.faction.updateMany({ where: { campaignId }, data: { military: 70 } })
    await prisma.army.update({ where: { factionId: ids.Vale }, data: { turnArrived: 4 } })
    await tickWars(ctx(4))
    expect((await prisma.war.findUniqueOrThrow({ where: { id: ids.war } })).momentum).toBeGreaterThan(early)
    await prisma.army.update({ where: { factionId: ids.Vale }, data: { turnArrived: null } })

    expect(await turn(5)).toEqual([])
    expect(await vale()).toMatchObject({ locationId: ids.Valehold, nextLocationId: ids.Ford, roadLeft: 1 })
    await prisma.location.update({ where: { id: ids.Ford }, data: { weather: 'STORM', weatherSeverity: 5 } })
    await turn(6)
    expect(await vale()).toMatchObject({ roadLeft: 1 })
    await prisma.location.update({ where: { id: ids.Ford }, data: { weather: 'CLEAR', weatherSeverity: 1 } })
    await turn(7)
    expect(await turn(8)).toEqual(['armyArrived:Vale'])
    expect(await vale()).toMatchObject({ locationId: ids.Gate, nextLocationId: null, turnArrived: 8 })
    expect(await turn(9)).toEqual([])

    await prisma.war.update({ where: { id: ids.war }, data: { status: 'RESOLVED' } })
    expect(await turn(10)).toEqual(['armyHome:Ash'])
    expect(await vale()).toMatchObject({ warId: null, turnArrived: null, locationId: ids.Ford })
    await turn(11)
    expect(await turn(12)).toEqual(['armyHome:Vale'])
    expect(await prisma.army.count({ where: { campaignId } })).toBe(0)
  })

  it('shows a player only what they have found, and the storyteller where the armies are', async () => {
    await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: ids.Millford, toLocationId: ids.Valehold, controllingFactionId: ids.Vale } })
    // Left over from before Gate changed hands: nothing moves on it now.
    await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: ids.Gate, toLocationId: ids.Valehold, controllingFactionId: ids.Vale } })

    // Somebody who leads Vale knows where their own army is.
    const user = await prisma.user.create({ data: { email: `${campaignId}@test.local`, password: 'x' } })
    const lead = await prisma.character.create({ data: { campaignId, userId: user.id, name: 'Kess', stats: {}, locationId: ids.Valehold } })
    await prisma.faction.update({ where: { id: ids.Vale }, data: { leaderCharacterId: lead.id } })
    const player = { userId: user.id, role: 'PLAYER' }
    const before = await worldMapFor(campaignId, player)
    expect(before.armies.map((a) => [a.factionId, a.at, a.doing])).toEqual([[ids.Vale, ids.Valehold, 'HOME'], [ids.Ash, ids.Gate, 'HOME']])
    await turn(4)
    await turn(5)

    const map = await worldMapFor(campaignId, player)
    expect(map.places).toHaveLength(4)
    expect(map.roads).toHaveLength(3)
    expect(map.trade).toEqual([{ id: expect.any(String), holderId: ids.Vale, through: [ids.Millford, ids.Valehold], state: 'OPEN' }])
    expect(map.armies.find((a) => a.factionId === ids.Vale)).toMatchObject({
      at: ids.Valehold, next: ids.Ford, along: 0.5, doing: 'MARCHING', against: ['Ash'], bound: ids.Gate, strength: 'strong',
    })
    expect(map.wars).toMatchObject([{ name: 'The Gate War', placeId: ids.Gate }])
    // Drawn once, for good.
    const spots = (view: typeof map) => view.places.map(({ id, x, y }) => ({ id, x, y }))
    expect(spots(map)).toEqual(spots(before))
    expect(await prisma.location.count({ where: { campaignId, mapX: null } })).toBe(0)

    const told = async () => {
      const { worldSummary } = await buildWorldSummaryForAI(campaignId)
      return buildUserPrompt({ world_summary: worldSummary, player_actions: [], action_mechanics: [], current_scene_intro: '' } as any)
    }
    expect(await told()).toContain('the army of Ash is at Gate, fighting; the army of Vale is on the road from Valehold to Ford')

    // Ford has not been found, and nor has Ash.
    await prisma.location.update({ where: { id: ids.Ford }, data: { isDiscovered: false } })
    await prisma.faction.update({ where: { id: ids.Ash }, data: { isDiscovered: false } })
    const fogged = await worldMapFor(campaignId, player)
    expect(JSON.stringify(fogged)).not.toContain(ids.Ford)
    expect(JSON.stringify(fogged)).not.toContain(ids.Ash)
    expect(JSON.stringify(fogged)).not.toContain('"Ash"')
    expect(fogged.wars).toEqual([])
    expect(fogged.places.find((p) => p.id === ids.Gate)).toMatchObject({ holderId: null, contested: true })
    expect(fogged.armies).toHaveLength(1)
    expect(await told()).not.toContain('Ford')
    expect((await worldMapFor(campaignId, { userId: 'somebody', role: 'ADMIN' })).places).toHaveLength(4)
    await prisma.user.delete({ where: { id: user.id } })
  })
})
