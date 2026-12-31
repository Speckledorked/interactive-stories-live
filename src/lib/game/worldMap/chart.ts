// Charting a world: working out where its places really are and saving it.
//
// 'new' and 'redraw' lay the whole map out again, roads included, since a
// road is as long as the ground it crosses. 'extend' leaves what is there
// alone and fits in only the places that are not on the map yet.

import { prisma } from '@/lib/prisma'
import { sketchGeography, type AddedPlace, type SketchedGeography } from '@/lib/ai/worldGeography'
import { retrieveRelevantLore } from '@/lib/ai/loreRetrieval'
import { detectApiBase, fetchWikiMaps, type WikiMap } from '@/lib/lore/mediaWikiClient'
import { deriveResourceSlots } from '../resourceSlots'
import { nameTheWorld } from '../worldName'
import { arrange, chartedOn, roadsBetween } from './geography'
import type { Spot } from './layout'
import { asSketch, layOut } from './otherWorld'
import { namedOn, placeOnPicture, readNames, type Picture } from './picture'

/** How many places a map should have for there to be something to look at. */
const FULL = { lore: 22, invented: 8 }
const MOST_ADDED = 14
const PAGES = { place: 45, chars: 700, overview: 3, overviewChars: 2500 }
const WIKI_MAP_WAIT_MS = 20_000

export type ChartMode = 'new' | 'redraw' | 'extend'
export interface Charted { placed: number; added: string[]; fromWikiMap: number }

const page = (title: string) => title.replace(/ \(part \d+\)$/, '')

/** What the lore says about where things are: a passage for each place already
 *  in the world, then the places its wiki makes most of. */
async function placeLore(campaignId: string, names: string[]): Promise<{ pages: Array<{ title: string; content: string }>; overview: string }> {
  const titles = names.flatMap((n) => [n, `${n} (part 1)`])
  const [named, leads, overviews] = await Promise.all([
    titles.length === 0 ? [] : prisma.loreEntry.findMany({
      where: { campaignId, title: { in: titles, mode: 'insensitive' } }, select: { title: true, content: true }, take: PAGES.place,
    }),
    prisma.loreEntry.findMany({
      where: { campaignId, tags: { hasEvery: ['place', 'lead'] } }, select: { title: true, content: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: PAGES.place,
    }),
    prisma.loreEntry.findMany({
      where: { campaignId, tags: { hasEvery: ['world', 'lead'] } }, select: { title: true, content: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: PAGES.overview,
    }),
  ])
  const found = [...named, ...leads]
  // Lore pasted in, or brought in before pages were sorted by kind.
  if (leads.length < 10) {
    found.push(...await retrieveRelevantLore(
      campaignId, 'cities, regions, kingdoms and landmarks, where they lie and what borders them', { maxEntries: 24, minSimilarity: 0.25 }
    ))
  }
  const pages = new Map<string, { title: string; content: string }>()
  for (const { title, content } of found) {
    const name = page(title)
    if (!pages.has(name.toLowerCase()) && pages.size < PAGES.place) pages.set(name.toLowerCase(), { title: name, content: content.slice(0, PAGES.chars) })
  }
  return { pages: [...pages.values()], overview: overviews.map((o) => o.content.slice(0, PAGES.overviewChars)).join('\n\n') }
}

/** The interactive maps of the wiki this world came from, if it has any. */
async function wikiMaps(campaignId: string): Promise<WikiMap[]> {
  const job = await prisma.loreImportJob.findFirst({
    where: { campaignId, sourceType: 'WIKI', sourceUrl: { not: null } }, select: { sourceUrl: true }, orderBy: { createdAt: 'desc' },
  })
  if (!job?.sourceUrl) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = detectApiBase(job.sourceUrl).then((api) => (api ? fetchWikiMaps(api) : []))
    const late = new Promise<WikiMap[]>((done) => { timer = setTimeout(() => done([]), WIKI_MAP_WAIT_MS) })
    return await Promise.race([read, late])
  } catch (error) {
    console.error('The wiki\'s own maps could not be read, charting without them:', error)
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Null when there was nothing to chart or it could not be read, in which case
 * nothing at all has changed.
 */
export async function chartWorld(campaignId: string, mode: ChartMode): Promise<Charted | null> {
  const [campaign, places, factions, loreCount, worlds] = await Promise.all([
    prisma.campaign.findUnique({ where: { id: campaignId }, select: { title: true, description: true, universe: true, mapSeas: true, mapPicture: true } }),
    prisma.location.findMany({
      // Other worlds have maps to themselves (homeWorld.ts).
      where: { campaignId, world: null }, select: { id: true, name: true, description: true, locationType: true, mapX: true, mapY: true, landmass: true, region: true, terrain: true }, orderBy: { id: 'asc' },
    }),
    prisma.faction.findMany({ where: { campaignId, isActive: true }, select: { id: true, name: true }, take: 30 }),
    prisma.loreEntry.count({ where: { campaignId } }),
    prisma.location.findMany({ where: { campaignId, world: { not: null } }, select: { world: true }, distinct: ['world'] }),
  ])
  if (!campaign) return null
  // There is nothing real to fit new places into on a map that was made up.
  // One an admin brought a picture for is theirs: places on it stay put.
  const picture: Picture | null = campaign.mapPicture ? { ...campaign.mapPicture, names: readNames(campaign.mapPicture.names) } : null
  const extend = picture !== null || (mode === 'extend' && campaign.mapSeas !== null)
  const fixed = new Map<string, Spot>(extend ? places.flatMap((p) => (p.mapX !== null && p.mapY !== null ? [[p.id, { x: p.mapX, y: p.mapY }] as const] : [])) : [])
  if (extend && fixed.size === places.length) return null

  const lore = loreCount > 0
  const full = lore ? FULL.lore : mode === 'new' ? FULL.invented : 0
  const more = Math.min(MOST_ADDED, Math.max(0, full - places.length))
  const [{ pages, overview }, maps, ownName] = await Promise.all([
    lore ? placeLore(campaignId, places.map((p) => p.name)) : { pages: [], overview: '' },
    lore ? wikiMaps(campaignId) : [],
    nameTheWorld(campaignId),
  ])
  const held = asSketch(fixed)
  const drawn = await sketchGeography({
    title: campaign.title, universe: campaign.universe || 'Original',
    description: [campaign.description, overview].filter(Boolean).join('\n\n'),
    places: places.map((p) => ({ name: p.name, description: p.description, type: p.locationType, x: held.get(p.id)?.x ?? null, y: held.get(p.id)?.y ?? null })),
    factions: factions.map((f) => f.name), pages, more, worlds: worlds.map((w) => w.world!), ownName,
  })
  if (!drawn) return null
  return prisma.$transaction((tx) => save(tx, { campaignId, drawn, maps, places, factions, fixed, held, picture }), { timeout: 30_000 })
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
interface Findings {
  campaignId: string
  drawn: SketchedGeography
  maps: WikiMap[]
  places: Array<{ id: string; name: string; region: string | null; terrain: string | null }>
  factions: Array<{ id: string; name: string }>
  fixed: Map<string, Spot>
  held: Map<string, Spot>
  picture: Picture | null
}

/** Places that turn out to be on another world go onto a map of that one. */
async function moveAbroad(tx: Tx, campaignId: string, drawn: SketchedGeography, places: Findings['places']): Promise<Set<string>> {
  const gone = new Set<string>()
  const worlds = new Map<string, Map<string, Spot>>()
  for (const p of drawn.places) {
    const id = p.world && places.find((o) => o.name.toLowerCase() === p.name.toLowerCase())?.id
    if (!id) continue
    gone.add(id)
    const there = worlds.get(p.world!) ?? new Map<string, Spot>()
    if (p.x !== null && p.y !== null) there.set(id, { x: p.x, y: p.y })
    worlds.set(p.world!, there)
    await tx.location.update({ where: { id }, data: { world: p.world, mapX: null, mapY: null, landmass: p.landmass, region: p.region, terrain: p.terrain } })
  }
  if (gone.size === 0) return gone
  const ids = [...gone]
  await tx.locationAdjacency.deleteMany({ where: { campaignId, OR: [{ locationAId: { in: ids } }, { locationBId: { in: ids } }] } })
  for (const [world, sketch] of worlds) await layOut(tx, campaignId, world, sketch)
  return gone
}

async function save(tx: Tx, { campaignId, drawn, maps, places: listed, factions, fixed, held, picture }: Findings): Promise<Charted> {
  const abroad = await moveAbroad(tx, campaignId, drawn, listed.filter((p) => !fixed.has(p.id)))
  const places = listed.filter((p) => !abroad.has(p.id))
  const names = new Set(places.map((p) => p.name.toLowerCase()))
  const added: Array<{ id: string; name: string; region: string | null; terrain: string | null }> = []
  for (const place of drawn.added.filter((a: AddedPlace) => !names.has(a.name.toLowerCase()))) {
    // Somebody may have reached it in a scene while this was being read.
    const there = await tx.location.findFirst({ where: { campaignId, name: { equals: place.name, mode: 'insensitive' } }, select: { id: true } })
    if (there) continue
    const { id } = await tx.location.create({
      data: {
        campaignId, name: place.name, description: place.description, locationType: place.type,
        ownerFactionId: factions.find((f) => f.name === place.owner)?.id ?? null,
        resourceSlots: deriveResourceSlots({ name: place.name, description: place.description, locationType: place.type ?? undefined }),
      },
      select: { id: true },
    })
    added.push({ id, name: place.name, region: place.region, terrain: place.terrain })
  }

  const all = [...places, ...added]
  const idOf = new Map(all.map((p) => [p.name.toLowerCase(), p.id]))
  const said = new Map([...drawn.places, ...drawn.added].flatMap((p) => { const id = idOf.get(p.name.toLowerCase()); return id ? [[id, p] as const] : [] }))
  const sketch = new Map<string, Spot>()
  for (const [id, p] of said) if (p.x !== null && p.y !== null) sketch.set(id, { x: p.x, y: p.y })
  for (const [id, s] of held) sketch.set(id, s)
  const charted = chartedOn(all, maps)
  const { spots: arranged, carry } = arrange({
    ids: all.map((p) => p.id), sketch, charted, fixed,
    bearings: [...said].flatMap(([from, p]) => p.bearings.flatMap(({ is, of }) => { const to = idOf.get(of.toLowerCase()); return to ? [{ from, is, of: to }] : [] })),
    regionOf: new Map(all.map((p) => [p.id, said.get(p.id)?.region ?? p.region])),
  })

  const spots = !picture ? arranged : placeOnPicture({
    ids: all.map((p) => p.id), old: arranged, picture, regionOf: new Map(all.map((p) => [p.id, said.get(p.id)?.region ?? p.region])),
    pins: new Map(all.flatMap((p) => { const at = fixed.get(p.id) ?? namedOn(picture, p.name); return at ? [[p.id, at] as const] : [] })),
  })

  for (const { id } of all) {
    const at = spots.get(id)!
    const known = said.get(id)
    if (fixed.has(id)) continue
    await tx.location.update({
      where: { id },
      data: { mapX: at.x, mapY: at.y, landmass: known?.landmass ?? null, region: known?.region ?? null, terrain: known?.terrain ?? null },
    })
  }
  if (fixed.size === 0) {
    await tx.campaign.update({ where: { id: campaignId }, data: { mapSeas: picture ? [] : drawn.seas.map((s) => ({ name: s.name, ...carry(s) })) } })
    // Roads on other worlds are none of this map's business.
    const ids = all.map((p) => p.id)
    await tx.locationAdjacency.deleteMany({ where: { campaignId, OR: [{ locationAId: { in: ids } }, { locationBId: { in: ids } }] } })
  }
  const roads = roadsBetween(all.map((p) => ({ id: p.id, ...spots.get(p.id)!, terrain: fixed.has(p.id) ? p.terrain : said.get(p.id)?.terrain })))
    .filter((r) => !fixed.has(r.locationAId) || !fixed.has(r.locationBId))
  if (roads.length > 0) await tx.locationAdjacency.createMany({ data: roads.map((r) => ({ campaignId, ...r })), skipDuplicates: true })
  return { placed: all.length - fixed.size + abroad.size, added: added.map((a) => a.name), fromWikiMap: charted.size }
}
