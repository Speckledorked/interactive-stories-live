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
import { tickLocationCondition } from '../locationConditionTick'
import { tickLogistics } from '../logisticsTick'
import { tickInformation } from '../informationTick'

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
    // The day it gets there is a battle, and Ash is by now the weaker.
    await prisma.faction.update({ where: { id: ids.Ash }, data: { military: 30 } })
    const swing = (await prisma.war.findUniqueOrThrow({ where: { id: ids.war } })).momentum
    expect(await turn(8)).toEqual(['battle:Vale', 'armyArrived:Vale'])
    expect((await prisma.war.findUniqueOrThrow({ where: { id: ids.war } })).momentum).toBeGreaterThan(swing)
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: ids.Ash } })).military).toBeLessThan(30)
    // Beaten at home, it has nowhere to fall back to.
    expect(await prisma.army.findUniqueOrThrow({ where: { factionId: ids.Ash } })).toMatchObject({ locationId: ids.Gate, nextLocationId: null })
    expect(await vale()).toMatchObject({ locationId: ids.Gate, nextLocationId: null, turnArrived: 8 })
    expect(await turn(9)).toEqual([])

    await prisma.war.update({ where: { id: ids.war }, data: { status: 'RESOLVED' } })
    expect(await turn(10)).toEqual(['armyHome:Ash'])
    expect(await vale()).toMatchObject({ warId: null, turnArrived: null, locationId: ids.Ford })
    await turn(11)
    expect(await turn(12)).toEqual(['armyHome:Vale'])
    expect(await prisma.army.count({ where: { campaignId } })).toBe(0)
  })

  it('beats an army on the road and sends it back the way it came, for those who hear of it to see', async () => {
    await prisma.faction.update({ where: { id: ids.Ash }, data: { military: 20 } })
    await prisma.location.update({ where: { id: ids.Gate }, data: { ownerFactionId: ids.Vale } })
    await place('Ashhold', { ownerFactionId: ids.Ash, population: 500 })
    await road('Gate', 'Ashhold', 4)
    const at = (locationId: string, next: string | null, left = 0, length = 0) => ({ campaignId, warId: ids.war, turnRaised: 3, locationId, nextLocationId: next, roadLeft: left, roadLength: length })
    // Vale marches on Ashhold as Ash marches out of it for Gate.
    await prisma.war.update({ where: { id: ids.war }, data: { contestedLocationId: ids.Gate } })
    await prisma.army.create({ data: { factionId: ids.Ash, ...at(ids.Ashhold, ids.Gate, 1, 4) } })
    await prisma.army.create({ data: { factionId: ids.Vale, ...at(ids.Gate, null), turnArrived: 3 } })
    expect(await turn(4)).toEqual(['battle:Vale'])
    const beaten = await prisma.army.findUniqueOrThrow({ where: { factionId: ids.Ash } })
    expect(beaten).toMatchObject({ locationId: ids.Gate, nextLocationId: ids.Ashhold, turnArrived: null })
    expect(await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'faction.battle' } })).toMatchObject({ targetId: ids.Vale, originLocationId: ids.Gate, significant: true })

    const user = await prisma.user.create({ data: { email: `${campaignId}@test.local`, password: 'x' } })
    await prisma.character.create({ data: { campaignId, userId: user.id, name: 'Kess', stats: {}, locationId: ids.Valehold } })
    const map = () => worldMapFor(campaignId, { userId: user.id, role: 'PLAYER' })
    expect((await map()).battles).toEqual([])
    expect((await worldMapFor(campaignId, { userId: 'somebody', role: 'ADMIN' })).battles).toMatchObject([{ placeId: ids.Gate, says: expect.stringContaining('Vale beats the army of Ash') }])
    for (const n of [5, 6, 7, 8, 9, 10]) await tickInformation(ctx(n))
    await prisma.worldMeta.update({ where: { campaignId }, data: { simulationTurn: 10 } })
    const garbled = await prisma.eventWitness.findFirstOrThrow({ where: { campaignId, characterId: { not: null } } })
    await prisma.eventWitness.update({ where: { id: garbled.id }, data: { distorted: false, distortionFlavor: null } })
    expect((await map()).battles).toHaveLength(1)
    await prisma.worldMeta.update({ where: { campaignId }, data: { simulationTurn: 30 } })
    expect((await map()).battles).toEqual([])
    await prisma.user.delete({ where: { id: user.id } })
  })

  it('eats the places it stops in, and cuts off trade through an enemy\'s', async () => {
    await place('Ashmill', { ownerFactionId: ids.Ash, population: 90 })
    await road('Ashmill', 'Gate', 1)
    const route = await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: ids.Ashmill, toLocationId: ids.Gate, controllingFactionId: ids.Ash } })
    await prisma.war.update({ where: { id: ids.war }, data: { contestedLocationId: null } })
    const army = (locationId: string) => prisma.army.upsert({
      where: { factionId: ids.Vale }, create: { campaignId, factionId: ids.Vale, warId: ids.war, locationId, turnRaised: 3 }, update: { locationId },
    })
    const score = async (name: string) => (await prisma.location.findUniqueOrThrow({ where: { id: ids[name] } })).conditionScore
    const cut = async () => (await prisma.supplyRoute.findUniqueOrThrow({ where: { id: route.id } })).isBlockaded
    await army(ids.Ashmill)
    const before = await score('Ashmill')
    await tickLocationCondition(ctx(5))
    await tickLogistics(ctx(5))
    expect(await score('Ashmill')).toBeLessThan(before)
    expect(await cut()).toBe(true)
    // Among its own it costs nothing, and what it cut off opens again.
    await army(ids.Valehold)
    const home = await score('Valehold')
    await tickLocationCondition(ctx(6))
    await tickLogistics(ctx(6))
    expect(await score('Valehold')).toBe(home)
    expect(await cut()).toBe(false)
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
