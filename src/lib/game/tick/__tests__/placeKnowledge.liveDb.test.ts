// Two characters and what each of them knows of the world, against real
// Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run placeKnowledge.liveDb

import { readFileSync } from 'fs'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { sketchHome } from '@/lib/ai/homeWorld'
import { askWorldName } from '@/lib/ai/worldName'
import { chartHomes } from '../../homeWorld'
import { learnPlaces } from '../../placeKnowledge'
import { simTurn } from '../../turnClock'
import { worldMapFor } from '../../worldMap/view'
import { tickInformation } from '../informationTick'
import { tickPlaceKnowledge } from '../placeKnowledgeTick'
import { persistWorldEvents } from '../worldEventLog'

vi.mock('@/lib/ai/worldName', () => ({ askWorldName: vi.fn(async () => 'Pallimustus') }))
vi.mock('@/lib/ai/homeWorld', async (real) => ({ ...(await real<object>()), sketchHome: vi.fn() }))

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('what each character knows of places (real database)', () => {
  let campaignId: string
  const ids: Record<string, string> = {}
  const users: Record<string, string> = {}
  const place = async (name: string, over: object = {}) =>
    (ids[name] = (await prisma.location.create({ data: { campaignId, name, isDiscovered: true, locationType: 'town', conditionScore: 60, population: 400, ownerFactionId: ids.Vale, ...over } })).id)
  const road = (a: string, b: string, distance: number) => {
    const [locationAId, locationBId] = [ids[a], ids[b]].sort()
    return prisma.locationAdjacency.create({ data: { campaignId, locationAId, locationBId, distance } })
  }
  const join = async (name: string, at: string, over: object = {}) => {
    users[name] = (await prisma.user.create({ data: { email: `${name}-${campaignId}@test.local`, password: 'x' } })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId: users[name] } })
    ids[name] = (await prisma.character.create({ data: { campaignId, userId: users[name], name, stats: {}, locationId: ids[at], currentLocation: at, ...over } })).id
  }
  const turn = async (n: number) => {
    const ctx = { campaignId, turnNumber: simTurn(n), factionCap: 10, npcCap: 20, dryRun: false, db: prisma }
    await tickInformation(ctx)
    await tickPlaceKnowledge(ctx)
  }
  const map = (name: string, over: object = {}) => worldMapFor(campaignId, { userId: users[name], role: 'PLAYER', ...over })
  const onMap = async (who: string, where: string) => (await map(who)).places.find((p) => p.name === where)
  const ruin = async (name: string, n: number) => {
    await prisma.location.update({ where: { id: ids[name] }, data: { conditionScore: 5 } })
    await persistWorldEvents(campaignId, simTurn(n), [{
      entityType: 'LOCATION_CONDITION', entityId: ids[name], entityName: name, campaignId, field: 'conditionScore',
      previousValue: 60, newValue: 5, reason: `${name} burned.`, significant: true, importance: 'MAJOR',
    }])
  }

  beforeEach(async () => {
    vi.mocked(sketchHome).mockReset()
    campaignId = (await prisma.campaign.create({ data: { title: 'Knowledge', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10 } })
    ids.Vale = (await prisma.faction.create({ data: { campaignId, name: 'Vale', isDiscovered: true } })).id
    await place('Millford')
    await place('Coldharbour')
    await road('Millford', 'Coldharbour', 4)
    await prisma.scene.create({ data: { campaignId, sceneNumber: 1, sceneIntroText: 'x', sceneResolutionText: 'done' } as any })
    await join('Wren', 'Millford')
    await join('Ash', 'Coldharbour')
    await learnPlaces(prisma, campaignId, simTurn(10))
  })
  afterEach(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } })
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } })
  })
  afterAll(() => prisma.$disconnect())

  it('shows a ruin at once to whoever stands in it, and to others when word comes', async () => {
    await ruin('Coldharbour', 11)
    await turn(11)
    expect(await onMap('Ash', 'Coldharbour')).toMatchObject({ condition: 'RUINED', known: 'NOW', here: ['Ash'] })
    expect(await onMap('Wren', 'Coldharbour')).toMatchObject({ condition: 'STABLE', known: 'NAMED', here: [] })
    for (const n of [12, 13, 14, 15]) await turn(n)
    expect((await onMap('Wren', 'Coldharbour'))!.condition).toBe('STABLE')
    await turn(16)
    expect((await onMap('Wren', 'Coldharbour'))!.condition).not.toBe('STABLE')
  })

  it('keeps a place one character found from the other until they meet or it is named', async () => {
    await place('Old Tower', { locationType: 'ruin', ownerFactionId: null, population: null })
    await place('Sunken Shrine', { locationType: 'ruin', ownerFactionId: null, population: null })
    await road('Coldharbour', 'Old Tower', 1)
    await prisma.character.update({ where: { id: ids.Ash }, data: { locationId: ids['Old Tower'] } })
    await turn(11)
    expect(await onMap('Ash', 'Old Tower')).toBeDefined()
    expect(await onMap('Wren', 'Old Tower')).toBeUndefined()

    const told = async () => (await buildWorldSummaryForAI(campaignId)).worldSummary.locations!.map((l) => [l.name, l.known_to])
    expect(Object.fromEntries(await told())).toMatchObject({ 'Old Tower': 'only Ash', 'Sunken Shrine': 'nobody here', Millford: undefined })

    await learnPlaces(prisma, campaignId, simTurn(11), { text: 'He speaks of the Sunken Shrine.', characterIds: [ids.Wren] })
    expect(await onMap('Wren', 'Sunken Shrine')).toMatchObject({ known: 'NAMED' })
    expect(await onMap('Ash', 'Sunken Shrine')).toBeUndefined()

    await prisma.character.update({ where: { id: ids.Ash }, data: { locationId: ids.Millford } })
    await turn(12)
    expect(await onMap('Wren', 'Old Tower')).toMatchObject({ known: 'TOLD' })
    expect(await onMap('Ash', 'Old Tower')).toMatchObject({ known: 'VISITED' })
    expect(await onMap('Ash', 'Sunken Shrine')).toMatchObject({ known: 'NAMED' })
    expect((await onMap('Ash', 'Millford'))!.here).toEqual(['Ash', 'Wren'])
  })

  it('gives somebody who joins late what anyone would know, and an admin the choice', async () => {
    await place('Old Tower', { locationType: 'ruin', ownerFactionId: null, population: null })
    await place('Hidden Vault', { isDiscovered: false })
    await join('Late', 'Millford')
    expect((await map('Late')).places.map((p) => p.name).sort()).toEqual(['Coldharbour', 'Millford'])
    const admin = await map('Late', { role: 'ADMIN' })
    expect(admin).toMatchObject({ mayLift: true, lifted: false })
    expect(admin.places).toHaveLength(2)
    expect((await map('Late', { role: 'ADMIN', everything: true })).places).toHaveLength(4)
    expect((await map('Late', { everything: true })).places).toHaveLength(2)
  })

  it('starts each of them with the map they would have', async () => {
    await prisma.scene.deleteMany({ where: { campaignId } })
    await place('Near Ruin', { locationType: 'ruin', ownerFactionId: null, population: null })
    await place('Far Ruin', { locationType: 'ruin', ownerFactionId: null, population: null })
    await road('Millford', 'Near Ruin', 1)
    await road('Coldharbour', 'Far Ruin', 9)
    await join('Local', 'Coldharbour', { homeland: 'Millford' })
    await join('Newcomer', 'Millford', { originFamiliarity: 'NEWCOMER' })
    await join('Outsider', 'Millford', { originFamiliarity: 'OUTSIDER' })
    const knows = async (who: string) => Object.fromEntries((await map(who)).places.map((p) => [p.name, p.known]))
    expect(await knows('Local')).toEqual({ Millford: 'VISITED', 'Near Ruin': 'TOLD', Coldharbour: 'NOW' })
    expect(await knows('Newcomer')).toEqual({ Millford: 'NOW', Coldharbour: 'NAMED' })
    expect(await knows('Outsider')).toEqual({ Millford: 'NOW' })
  })

  it('gives an outsider their own world, which nobody here knows until it is spoken of', async () => {
    const at = (name: string, x: number, y: number) => ({ name, description: `${name}.`, type: 'city', x, y, landmass: 'Australia', region: null, terrain: 'coast' as const, population: 300_000 })
    vi.mocked(sketchHome).mockResolvedValue({ world: 'Earth', startsThere: false, places: [at('Melbourne', 60, 80), at('Sydney', 70, 70), at('Millford', 10, 10)] })
    await join('Jason', 'Millford', { originFamiliarity: 'OUTSIDER', homeland: 'Melbourne' })
    expect(await chartHomes(campaignId)).toBe(0)
    expect(await chartHomes(campaignId)).toBe(0)
    expect(sketchHome).toHaveBeenCalledTimes(1)
    expect(sketchHome).toHaveBeenCalledWith(expect.objectContaining({ ownName: 'Pallimustus' }))
    expect(askWorldName).toHaveBeenCalledTimes(1)
    expect((await map('Jason')).worldName).toBe('Pallimustus')

    const his = await map('Jason')
    expect(his.places.map((p) => [p.name, p.world, p.known]).sort()).toEqual([['Melbourne', 'Earth', 'VISITED'], ['Millford', null, 'NOW'], ['Sydney', 'Earth', 'TOLD']])
    // One road there, and none between the worlds.
    const earth = await prisma.location.findMany({ where: { campaignId, world: 'Earth' }, select: { id: true } })
    const edges = await prisma.locationAdjacency.findMany({ where: { campaignId } })
    const isEarth = (id: string) => earth.some((p) => p.id === id)
    expect(edges.filter((e) => isEarth(e.locationAId) !== isEarth(e.locationBId))).toEqual([])
    expect(edges.filter((e) => isEarth(e.locationAId))).toHaveLength(1)

    expect((await map('Ash')).places.some((p) => p.world)).toBe(false)
    const told = Object.fromEntries((await buildWorldSummaryForAI(campaignId)).worldSummary.locations!.map((l) => [l.name, [l.known_to, l.ground]]))
    expect(told.Melbourne).toEqual(['only Jason', expect.stringContaining('another world, Earth')])
    await learnPlaces(prisma, campaignId, simTurn(11), { text: 'He speaks of Melbourne.', characterIds: [ids.Ash] })
    expect(await onMap('Ash', 'Melbourne')).toMatchObject({ known: 'NAMED', world: 'Earth' })

    // Gone home, he hears nothing of what happens here.
    await prisma.character.update({ where: { id: ids.Jason }, data: { locationId: (await prisma.location.findFirstOrThrow({ where: { campaignId, name: 'Sydney' } })).id } })
    await ruin('Coldharbour', 12)
    for (const n of [12, 14, 20, 30]) await turn(n)
    expect(await prisma.eventWitness.count({ where: { characterId: ids.Jason } })).toBe(0)
    expect(await prisma.eventWitness.count({ where: { characterId: ids.Wren } })).toBeGreaterThan(0)
    // Somewhere new he finds there is there.
    const { resolveOrCreateLocationId } = await import('../../worldUpdaters/locations')
    const id = await resolveOrCreateLocationId(prisma, campaignId, 'Bondi', true)
    expect(await prisma.location.findUniqueOrThrow({ where: { id: id! } })).toMatchObject({ world: 'Earth' })
    // This world by its own name is still this world.
    const { applyLocationChanges } = await import('../../worldUpdaters/locations')
    await applyLocationChanges(prisma, campaignId, [{ name: 'Rimaros', is_new: true, world: 'pallimustus' }], true)
    expect(await prisma.location.findFirstOrThrow({ where: { campaignId, name: 'Rimaros' } })).toMatchObject({ world: null })
  })

  it('leaves an outsider for another try when their world cannot be worked out', async () => {
    vi.mocked(sketchHome).mockResolvedValue(null)
    await join('Jason', 'Millford', { originFamiliarity: 'OUTSIDER' })
    expect(await chartHomes(campaignId)).toBe(1)
    vi.mocked(sketchHome).mockResolvedValue({ world: null, places: [], startsThere: false })
    expect(await chartHomes(campaignId)).toBe(0)
    expect(await prisma.character.findUniqueOrThrow({ where: { id: ids.Jason } })).toMatchObject({ homeWorld: '' })
    expect((await map('Jason')).places).toHaveLength(1)
  })

  it('leaves everybody already playing with the map they had', async () => {
    await place('Old Tower', { locationType: 'ruin', ownerFactionId: null, population: null })
    await place('Hidden Vault', { isDiscovered: false })
    const route = await prisma.supplyRoute.create({ data: { campaignId, fromLocationId: ids.Millford, toLocationId: ids.Coldharbour, isBlockaded: true } })
    await prisma.placeKnowledge.deleteMany({ where: { campaignId } })
    const sql = readFileSync('prisma/migrations/20261231130000_place_knowledge/migration.sql', 'utf8')
    await prisma.$executeRawUnsafe(`${sql.slice(sql.indexOf('INSERT INTO')).replace(/;\s*$/, '')} ON CONFLICT DO NOTHING`)
    const view = await map('Wren')
    expect(view.places.map((p) => p.name).sort()).toEqual(['Coldharbour', 'Millford', 'Old Tower'])
    expect(view.trade).toMatchObject([{ id: route.id, state: 'BLOCKADED' }])
  })

  it('hides a war and its armies until word of them comes', async () => {
    ids.Foe = (await prisma.faction.create({ data: { campaignId, name: 'Foe', isDiscovered: true } })).id
    const war = await prisma.war.create({ data: {
      campaignId, name: 'The Harbour War', attackerFactionId: ids.Foe, defenderFactionId: ids.Vale, contestedLocationId: ids.Coldharbour, startedTurn: 11,
      participants: { create: [{ factionId: ids.Foe, side: 'ATTACKER', joinedTurn: 11 }, { factionId: ids.Vale, side: 'DEFENDER', joinedTurn: 11 }] },
    } })
    await prisma.army.create({ data: { campaignId, factionId: ids.Foe, warId: war.id, locationId: ids.Coldharbour, turnRaised: 11, turnArrived: 11 } })
    await persistWorldEvents(campaignId, simTurn(11), [{
      entityType: 'FACTION', entityId: ids.Foe, entityName: 'Foe', campaignId, field: 'warDeclared', previousValue: 'at peace', newValue: 'at war', reason: 'War.',
      significant: true, importance: 'MAJOR', originLocationId: ids.Coldharbour, relatedIds: [ids.Vale, ids.Coldharbour],
    }])
    await turn(11)
    expect((await map('Ash')).wars).toHaveLength(1)
    expect((await map('Ash')).armies.some((a) => a.factionId === ids.Foe)).toBe(true)
    expect((await map('Wren')).wars).toEqual([])
    expect((await map('Wren')).armies.some((a) => a.factionId === ids.Foe)).toBe(false)
    for (const n of [12, 13, 14, 15, 16]) await turn(n)
    expect((await map('Wren')).wars).toHaveLength(1)
  })
})
