// Charting a world from its lore, against real Postgres. The one call that
// reads the geography is stood in for. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run chart.liveDb

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

vi.mock('@/lib/ai/worldName', () => ({ askWorldName: vi.fn(async () => null) }))
vi.mock('@/lib/ai/worldGeography', () => ({ sketchGeography: vi.fn() }))
vi.mock('@/lib/ai/loreRetrieval', () => ({ retrieveRelevantLore: vi.fn(async () => []) }))
vi.mock('@/lib/lore/mediaWikiClient', () => ({ detectApiBase: vi.fn(async () => 'api'), fetchWikiMaps: vi.fn(async () => []) }))

import { prisma } from '@/lib/prisma'
import { sketchGeography } from '@/lib/ai/worldGeography'
import { fetchWikiMaps } from '@/lib/lore/mediaWikiClient'
import { buildLoreDigest } from '@/lib/lore/loreDigest'
import { attachLocationToGraph } from '../../locationGraph'
import { chartWorld } from '../chart'
import { worldMapFor } from '../view'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip
const place = (name: string, x: number, y: number, over: object = {}) => ({ name, x, y, world: null, landmass: 'Weald', region: 'North', terrain: 'forest' as const, bearings: [], ...over })

describeIfDb('chartWorld (real database)', () => {
  let campaignId: string
  let jobId: string
  const spots = async () => Object.fromEntries((await prisma.location.findMany({ where: { campaignId } })).map((l) => [l.name, l]))
  const lore = (title: string, tags: string[]) => prisma.loreEntry.create({ data: { campaignId, jobId, title, content: `About ${title}.`, contentHash: title, tags } })

  beforeEach(async () => {
    vi.clearAllMocks()
    campaignId = (await prisma.campaign.create({ data: { title: 'Chart Test', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    await prisma.worldMeta.create({ data: { campaignId } })
    jobId = (await prisma.loreImportJob.create({ data: { campaignId, sourceType: 'WIKI', sourceUrl: 'https://w.example' } })).id
    const vale = await prisma.faction.create({ data: { campaignId, name: 'Vale', isDiscovered: true } })
    for (const name of ['Valehold', 'Mill']) await prisma.location.create({ data: { campaignId, name, ownerFactionId: vale.id, isDiscovered: true } })
    const [a, b] = await prisma.location.findMany({ where: { campaignId }, orderBy: { id: 'asc' } })
    await prisma.locationAdjacency.create({ data: { campaignId, locationAId: a.id, locationBId: b.id, distance: 9 } })
    await lore('Valehold (part 1)', ['place', 'lead'])
    await lore('High Pass', ['place', 'lead'])
    await lore('Some Song', [])
    vi.mocked(sketchGeography).mockResolvedValue({
      places: [place('Valehold', 50, 50), place('Mill', 50, 80)],
      added: [{ ...place('High Pass', 50, 10, { bearings: [{ is: 'north', of: 'Valehold' }] }), description: 'A pass.', type: 'landmark', owner: 'Vale' }],
      seas: [{ name: 'The Narrow Sea', x: 80, y: 50 }],
    })
  })
  afterEach(async () => { await prisma.campaign.deleteMany({ where: { id: campaignId } }) })
  afterAll(() => prisma.$disconnect())

  it('lays the world out from its lore, adds what was missing, and makes the roads follow', async () => {
    expect(await chartWorld(campaignId, 'new')).toEqual({ placed: 3, added: ['High Pass'], fromWikiMap: 0 })
    const asked = vi.mocked(sketchGeography).mock.calls[0][0]
    expect(asked.pages.map((p) => p.title).sort()).toEqual(['High Pass', 'Valehold'])
    const at = await spots()
    expect(at['High Pass'].mapY!).toBeLessThan(at.Valehold.mapY!)
    expect(at.Mill.mapY!).toBeGreaterThan(at.Valehold.mapY!)
    expect(at['High Pass']).toMatchObject({ region: 'North', terrain: 'forest', ownerFactionId: at.Valehold.ownerFactionId })
    const roads = await prisma.locationAdjacency.findMany({ where: { campaignId } })
    expect(roads).toHaveLength(2)
    expect(roads.every((r) => r.distance < 9)).toBe(true)

    const map = await worldMapFor(campaignId, { userId: 'somebody', role: 'PLAYER' })
    expect(map).toMatchObject({ charted: true, mayRedraw: false, seas: [{ name: 'The Narrow Sea' }] })
    expect((await worldMapFor(campaignId, { userId: 'somebody', role: 'ADMIN' })).mayRedraw).toBe(true)
  })

  it('takes places from the wiki\'s own map over the sketch', async () => {
    vi.mocked(fetchWikiMaps).mockResolvedValue([{ title: 'Weald', markers: [{ name: 'Mill', x: 0, y: 0 }, { name: 'Valehold', x: 100, y: 0 }, { name: 'High Pass', x: 200, y: 0 }] }])
    expect((await chartWorld(campaignId, 'redraw'))!.fromWikiMap).toBe(3)
    const at = await spots()
    expect(at.Mill.mapX!).toBeLessThan(at.Valehold.mapX!)
    expect(at.Mill.mapY).toBe(at.Valehold.mapY)
  })

  it('moves nothing players know when it only fills in what is missing', async () => {
    await chartWorld(campaignId, 'new')
    expect(await chartWorld(campaignId, 'extend')).toBeNull()
    const before = await spots()
    await prisma.location.create({ data: { campaignId, name: 'Fen' } })
    vi.mocked(sketchGeography).mockResolvedValue({ places: [place('Fen', 90, 50)], added: [], seas: [] })
    expect(await chartWorld(campaignId, 'extend')).toMatchObject({ placed: 1 })
    const after = await spots()
    for (const name of ['Valehold', 'Mill', 'High Pass']) expect([after[name].mapX, after[name].mapY]).toEqual([before[name].mapX, before[name].mapY])
    expect(after.Fen.mapX).not.toBeNull()
    expect(await prisma.locationAdjacency.count({ where: { campaignId, OR: [{ locationAId: after.Fen.id }, { locationBId: after.Fen.id }] } })).toBeGreaterThan(0)
    expect((await prisma.campaign.findUnique({ where: { id: campaignId } }))!.mapSeas).toHaveLength(1)
  })

  it('gives a place on another world a map of its own', async () => {
    for (const name of ['Perth', 'Leeds']) await prisma.location.create({ data: { campaignId, name, isDiscovered: true } })
    vi.mocked(sketchGeography).mockResolvedValue({
      places: [place('Valehold', 50, 50), place('Mill', 50, 80), place('Perth', 10, 90, { world: 'Earth' }), place('Leeds', 20, 10, { world: 'Earth' })], added: [], seas: [],
    })
    expect(await chartWorld(campaignId, 'redraw')).toMatchObject({ placed: 4 })
    const at = await spots()
    expect([at.Perth.world, at.Leeds.world, at.Mill.world]).toEqual(['Earth', 'Earth', null])
    expect(at.Leeds.mapY!).toBeLessThan(at.Perth.mapY!)
    const roads = await prisma.locationAdjacency.findMany({ where: { campaignId } })
    const earth = [at.Perth.id, at.Leeds.id]
    expect(roads.map((r) => earth.includes(r.locationAId) === earth.includes(r.locationBId))).toEqual([true, true])
    // Redrawing this world leaves that one alone.
    await chartWorld(campaignId, 'redraw')
    expect((await spots()).Perth).toMatchObject({ world: 'Earth', mapX: at.Perth.mapX })
    expect(await prisma.locationAdjacency.count({ where: { campaignId } })).toBe(2)
    expect(vi.mocked(sketchGeography).mock.calls[1][0]).toMatchObject({ worlds: ['Earth'], places: [{ name: expect.any(String) }, { name: expect.any(String) }] })
  })

  it('changes nothing at all when the geography cannot be read', async () => {
    vi.mocked(sketchGeography).mockResolvedValue(null)
    expect(await chartWorld(campaignId, 'redraw')).toBeNull()
    expect(await prisma.locationAdjacency.count({ where: { campaignId } })).toBe(1)
    expect(await prisma.location.count({ where: { campaignId, mapX: { not: null } } })).toBe(0)
  })

  it('puts a place found in play beside where the story was', async () => {
    await chartWorld(campaignId, 'new')
    const at = await spots()
    const user = await prisma.user.create({ data: { email: `${campaignId}@test.local`, password: 'x' } })
    await prisma.character.create({ data: { campaignId, userId: user.id, name: 'Kess', stats: {}, locationId: at.Mill.id } })
    const barn = await prisma.location.create({ data: { campaignId, name: 'Barn', isDiscovered: true } })
    await attachLocationToGraph(prisma as any, campaignId, barn.id)
    await worldMapFor(campaignId, { userId: 'somebody', role: 'PLAYER' })
    const now = (await spots()).Barn
    expect(Math.hypot(now.mapX! - at.Mill.mapX!, now.mapY! - at.Mill.mapY!)).toBeLessThan(220)
    expect(now.landmass).toBe('Weald')
    await prisma.user.delete({ where: { id: user.id } })
  })

  it('builds the digest from the essential pages before the rest', async () => {
    const digest = await buildLoreDigest(prisma, campaignId, { maxEntries: 2 })
    expect(digest!.digest).toMatch(/Valehold \(part 1\)|High Pass/)
    expect(digest!.sampledEntries).toBe(2)
  })
})
