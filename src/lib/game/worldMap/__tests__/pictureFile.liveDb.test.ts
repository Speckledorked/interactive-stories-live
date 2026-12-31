// A map picture of the admin's own, against real Postgres and real pictures.
// Only the file store and the reading of names are stood in for.
// Opt-in: RUN_DB_TESTS=1

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import sharp from 'sharp'

const store = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('@/lib/blob/mapPictureStorage', () => ({
  uploadMapPicture: vi.fn(async (_: string, image: Buffer) => { const url = `blob:${store.size}-${Math.random()}`; store.set(url, image); return url }),
  fetchMapPicture: vi.fn(async (url: string) => store.get(url)),
  deleteMapPicture: vi.fn(async (url: string) => { store.delete(url) }),
}))
vi.mock('@/lib/ai/mapPicture', () => ({ readMapPicture: vi.fn() }))
vi.mock('@/lib/ai/worldName', () => ({ askWorldName: vi.fn(async () => null) }))
vi.mock('@/lib/ai/worldGeography', () => ({ sketchGeography: vi.fn() }))
vi.mock('@/lib/ai/loreRetrieval', () => ({ retrieveRelevantLore: vi.fn(async () => []) }))

import { prisma } from '@/lib/prisma'
import { readMapPicture } from '@/lib/ai/mapPicture'
import { sketchGeography } from '@/lib/ai/worldGeography'
import { learnPlaces } from '../../placeKnowledge'
import { simTurn } from '../../turnClock'
import { chartWorld } from '../chart'
import { BadPicture, movePlace, pictureFor, removePicture, setPicture } from '../pictureFile'
import { worldMapFor } from '../view'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('a map picture of their own (real database)', () => {
  let campaignId: string
  let userId: string
  const gold = () => sharp({ create: { width: 1000, height: 600, channels: 3, background: '#c8a040' } }).png().toBuffer()
  const names = [{ name: 'Valehold', x: 200, y: 300 }, { name: 'Mill', x: 350, y: 300 }, { name: 'High Pass', x: 500, y: 300 }, { name: 'Far Isle', x: 800, y: 300 }]
  const spots = async () => Object.fromEntries((await prisma.location.findMany({ where: { campaignId } })).map((l) => [l.name, { id: l.id, x: l.mapX, y: l.mapY }]))
  const roads = async () => {
    const by = Object.fromEntries(Object.entries(await spots()).map(([n, s]) => [s.id, n]))
    return Object.fromEntries((await prisma.locationAdjacency.findMany({ where: { campaignId } })).map((r) => [[by[r.locationAId], by[r.locationBId]].sort().join('-'), r.distance]))
  }
  const player = () => ({ userId, role: 'PLAYER' as const })

  beforeEach(async () => {
    vi.clearAllMocks()
    store.clear()
    userId = (await prisma.user.create({ data: { email: `picture-${Date.now()}-${Math.random()}@test.example`, password: 'x' } })).id
    campaignId = (await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    await prisma.worldMeta.create({ data: { campaignId } })
    for (const [name, x, y] of [['Valehold', 0, 0], ['Mill', 0, 100], ['High Pass', 0, 200]] as const) await prisma.location.create({ data: { campaignId, name, isDiscovered: name !== 'High Pass', mapX: x, mapY: y } })
    const here = await prisma.location.findFirstOrThrow({ where: { campaignId, name: 'Valehold' } })
    await prisma.character.create({ data: { campaignId, userId, name: 'Jo', locationId: here.id } })
    vi.mocked(readMapPicture).mockResolvedValue(names)
  })
  afterEach(async () => {
    await prisma.campaign.deleteMany({ where: { id: campaignId } })
    await prisma.user.deleteMany({ where: { id: userId } })
  })
  afterAll(() => prisma.$disconnect())

  it('puts places where the picture names them, and the roads follow, also when one is moved', async () => {
    expect(await setPicture(campaignId, await gold())).toEqual({ pinned: 3, estimated: 0, unread: false })
    expect(await spots()).toMatchObject({ Valehold: { x: 200, y: 300 }, Mill: { x: 350, y: 300 }, 'High Pass': { x: 500, y: 300 } })
    expect(await roads()).toEqual({ 'Mill-Valehold': 1, 'High Pass-Mill': 1 })
    expect(await movePlace(campaignId, (await spots()).Mill.id, { x: 900, y: 9999 })).toBe(true)
    expect((await spots()).Mill).toMatchObject({ x: 900, y: 560 })
    expect(await roads()).toEqual({ 'High Pass-Valehold': 2, 'High Pass-Mill': 3 })
    expect(await movePlace(campaignId, 'nowhere', { x: 1, y: 1 })).toBe(false)
  })

  it('gives a player a file with nothing in it of what they do not know, and an admin the whole of it', async () => {
    await setPicture(campaignId, await gold())
    const { data, info } = await sharp((await pictureFor(campaignId, player()))!).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)]
    expect(at(200, 300)[3]).toBe(255)
    for (const x of [500, 800, 990]) expect(at(x, 300)).toEqual([0, 0, 0, 0])
    const view = await worldMapFor(campaignId, player())
    expect(view.picture).toMatchObject({ w: 1000, h: 600 })
    expect(JSON.stringify(view)).not.toMatch(/High Pass|Far Isle|blob:/)

    const all = await sharp((await pictureFor(campaignId, { userId: 'nobody', role: 'ADMIN' }))!).metadata()
    expect(all.hasAlpha).toBe(false)
  })

  it('shows more, under a new name, once they find somewhere', async () => {
    await setPicture(campaignId, await gold())
    const before = (await worldMapFor(campaignId, player())).picture!.key
    expect((await worldMapFor(campaignId, player())).picture!.key).toBe(before)
    const { id } = await prisma.location.update({ where: { id: (await spots())['High Pass'].id }, data: { isDiscovered: true } })
    await prisma.character.updateMany({ where: { campaignId }, data: { locationId: id } })
    await learnPlaces(prisma, campaignId, simTurn(1))
    expect((await worldMapFor(campaignId, player())).picture!.key).not.toBe(before)
  })

  it('puts a place found in play where the picture has it, or at least on it', async () => {
    await setPicture(campaignId, await gold())
    const from = (await spots())['High Pass'].id
    for (const name of ['Far Isle', 'Old Well']) {
      const { id } = await prisma.location.create({ data: { campaignId, name } })
      await prisma.locationAdjacency.create({ data: { campaignId, locationAId: from, locationBId: id, distance: 9 } })
    }
    await worldMapFor(campaignId, player())
    const now = await spots()
    expect(now['Far Isle']).toMatchObject({ x: 800, y: 300 })
    expect((await roads())['Far Isle-High Pass'] ?? 0).toBeLessThan(9)
    expect(now['Old Well'].x).toBeGreaterThan(0)
    expect(now['Old Well'].x).toBeLessThan(1000)
  })

  it('is not undone by charting the world again', async () => {
    await setPicture(campaignId, await gold())
    vi.mocked(sketchGeography).mockResolvedValue({ places: [], seas: [{ name: 'S', x: 1, y: 1 }], added: [{ name: 'Far Isle', x: 1, y: 1, world: null, landmass: null, region: null, terrain: 'island', bearings: [], description: 'd', type: null, owner: null }] })
    await prisma.location.create({ data: { campaignId, name: 'Somewhere' } })
    await chartWorld(campaignId, 'redraw')
    const now = await spots()
    expect(now.Valehold).toMatchObject({ x: 200, y: 300 })
    expect(now['Far Isle']).toMatchObject({ x: 800, y: 300 })
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })).mapSeas).toEqual([])
  })

  it('can be replaced and removed, leaving no file behind and every place where it was', async () => {
    await setPicture(campaignId, await gold())
    vi.mocked(readMapPicture).mockResolvedValueOnce(null)
    expect(await setPicture(campaignId, await gold())).toEqual({ pinned: 0, estimated: 3, unread: true })
    expect(store.size).toBe(1)
    const before = await spots()
    expect(await removePicture(campaignId)).toBe(true)
    expect(store.size).toBe(0)
    expect(await spots()).toEqual(before)
    expect((await worldMapFor(campaignId, player())).picture).toBeNull()
    expect(await pictureFor(campaignId, player())).toBeNull()
    expect(await removePicture(campaignId)).toBe(false)
  })

  it('turns away what is not a map picture, changing nothing', async () => {
    await expect(setPicture(campaignId, Buffer.from('hello'))).rejects.toBeInstanceOf(BadPicture)
    await expect(setPicture(campaignId, await sharp({ create: { width: 2000, height: 210, channels: 3, background: '#fff' } }).png().toBuffer())).rejects.toBeInstanceOf(BadPicture)
    expect(store.size).toBe(0)
    expect((await spots()).Valehold).toMatchObject({ x: 0, y: 0 })
  })
})
