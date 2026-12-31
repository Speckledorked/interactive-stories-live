// Putting a map picture into a world, taking it out, moving what is pinned to
// it, and showing each viewer the part of it their character knows.

import sharp from 'sharp'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readMapPicture } from '@/lib/ai/mapPicture'
import { deleteMapPicture, fetchMapPicture, uploadMapPicture } from '@/lib/blob/mapPictureStorage'
import { roadsBetween } from './geography'
import type { Spot } from './layout'
import { hiddenNames, keepOn, namedOn, placeOnPicture, readNames, scaleOf, uncovered, type Picture } from './picture'
import { worldMapFor, type Viewer } from './view'

/** As large as one is kept, on its longer side. */
const KEPT_AT = 2400
const MOST_PIXELS = 50_000_000

type Tx = Prisma.TransactionClient

/** Roads follow the ground. Those of a place not on the map yet stay as they are. */
async function remakeRoads(tx: Tx, campaignId: string): Promise<void> {
  const placed = await tx.location.findMany({ where: { campaignId, world: null, mapX: { not: null }, mapY: { not: null } }, select: { id: true, mapX: true, mapY: true, terrain: true }, orderBy: { id: 'asc' } })
  const ids = placed.map((p) => p.id)
  await tx.locationAdjacency.deleteMany({ where: { campaignId, locationAId: { in: ids }, locationBId: { in: ids } } })
  const roads = roadsBetween(placed.map((p) => ({ id: p.id, x: p.mapX!, y: p.mapY!, terrain: p.terrain })))
  if (roads.length > 0) await tx.locationAdjacency.createMany({ data: roads.map((r) => ({ campaignId, ...r })), skipDuplicates: true })
}

/** Not a picture, or not one that can be used. The message is for the admin. */
export class BadPicture extends Error {}

export interface PictureSet {
  /** Places the picture names, and those that went on by estimate. */
  pinned: number
  estimated: number
  /** The names on it could not be read at all. */
  unread: boolean
}

export async function setPicture(campaignId: string, upload: Buffer): Promise<PictureSet> {
  let image: Buffer, width: number, height: number
  try {
    const made = await sharp(upload, { limitInputPixels: MOST_PIXELS }).rotate()
      .resize(KEPT_AT, KEPT_AT, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#e8dcbc' }).webp({ quality: 84 }).toBuffer({ resolveWithObject: true })
    image = made.data
    width = made.info.width
    height = made.info.height
  } catch {
    throw new BadPicture('That file could not be read as a picture.')
  }
  if (Math.min(width, height) < 200) throw new BadPicture('That picture is too small to be a map.')
  if (Math.max(width, height) > Math.min(width, height) * 5) throw new BadPicture('That picture is too long and narrow to be a map.')

  const places = await prisma.location.findMany({ where: { campaignId, world: null }, select: { id: true, name: true, region: true, mapX: true, mapY: true } })
  const read = await readMapPicture(image, { width, height }, places.map((p) => p.name))
  const names = read ?? []
  const pinsFor = (scale: number) => new Map(places.flatMap((p) => { const at = namedOn({ width, height, scale, names }, p.name); return at ? [[p.id, at] as const] : [] }))
  const scale = scaleOf(width, height, [...pinsFor(1).values()], places.length)
  const picture: Picture = { width, height, scale, names }
  const pins = pinsFor(scale)
  const spots = placeOnPicture({
    ids: places.map((p) => p.id), pins, picture,
    old: new Map(places.flatMap((p) => (p.mapX !== null && p.mapY !== null ? [[p.id, { x: p.mapX, y: p.mapY }] as const] : []))),
    regionOf: new Map(places.map((p) => [p.id, p.region])),
  })

  const url = await uploadMapPicture(campaignId, image)
  let before: string | undefined
  try {
    await prisma.$transaction(async (tx) => {
      before = (await tx.mapPicture.findUnique({ where: { campaignId }, select: { url: true } }))?.url
      const json = names as unknown as Prisma.InputJsonValue
      await tx.mapPicture.upsert({
        where: { campaignId },
        create: { campaignId, url, width, height, scale, names: json },
        update: { url, width, height, scale, names: json },
      })
      // The picture has its own seas, with their names on them.
      await tx.campaign.update({ where: { id: campaignId }, data: { mapSeas: [] } })
      for (const [id, s] of spots) await tx.location.updateMany({ where: { id, campaignId }, data: { mapX: s.x, mapY: s.y } })
      await remakeRoads(tx, campaignId)
    }, { timeout: 30_000 })
  } catch (error) {
    await deleteMapPicture(url)
    throw error
  }
  if (before) await deleteMapPicture(before)
  return { pinned: pins.size, estimated: places.length - pins.size, unread: read === null }
}

/** Places stay where they are, on a map the game draws round them. */
export async function removePicture(campaignId: string): Promise<boolean> {
  const picture = await prisma.mapPicture.findUnique({ where: { campaignId }, select: { url: true } })
  if (!picture) return false
  await prisma.mapPicture.deleteMany({ where: { campaignId } })
  await deleteMapPicture(picture.url)
  return true
}

/** Put a place somewhere else on the picture. False when there is no such place, or no picture. */
export async function movePlace(campaignId: string, locationId: string, to: Spot): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const picture = await tx.mapPicture.findUnique({ where: { campaignId } })
    if (!picture) return false
    const at = keepOn(picture, to)
    const { count } = await tx.location.updateMany({ where: { id: locationId, campaignId, world: null }, data: { mapX: at.x, mapY: at.y } })
    if (count > 0) await remakeRoads(tx, campaignId)
    return count > 0
  }, { timeout: 20_000 })
}

/** The picture as this viewer may see it. What they do not know of is not in the file at all. */
export async function pictureFor(campaignId: string, viewer: Viewer): Promise<Buffer | null> {
  const row = await prisma.mapPicture.findUnique({ where: { campaignId } })
  if (!row) return null
  const [view, image] = await Promise.all([worldMapFor(campaignId, viewer), fetchMapPicture(row.url)])
  if (view.lifted) return image
  // The picture is of the story's own world.
  const places = view.places.filter((p) => !p.world)
  const known = new Set(places.map((p) => p.id))
  const others = await prisma.location.findMany({ where: { campaignId, world: null, id: { notIn: [...known] }, mapX: { not: null }, mapY: { not: null } }, select: { mapX: true, mapY: true } })
  const picture: Picture = { ...row, names: readNames(row.names) }
  const shows = uncovered(picture, places, [...others.map((o) => ({ x: o.mapX!, y: o.mapY! })), ...hiddenNames(picture, places.map((p) => p.name))])
  // Black, as see-through as the ground is unknown, and the picture cut to it.
  const rgba = Buffer.alloc(shows.data.length * 4)
  shows.data.forEach((v, i) => { rgba[i * 4 + 3] = v })
  const cover = await sharp(rgba, { raw: { width: shows.width, height: shows.height, channels: 4 } }).resize(row.width, row.height, { fit: 'fill', kernel: 'linear' }).png().toBuffer()
  return sharp(image).ensureAlpha().composite([{ input: cover, blend: 'dest-in' }]).webp({ quality: 82 }).toBuffer()
}
