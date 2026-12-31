// Where outsiders are from.
//
// An outsider knows nothing of the world the story is set in and everything
// anybody would of their own. That world gets a map to itself, which only
// those from there know until they talk of it (placeKnowledge.ts). Nothing
// the simulation does reaches it: it has no factions, armies or trade, and no
// news passes either way.

import { prisma } from '@/lib/prisma'
import { sketchHome } from '@/lib/ai/homeWorld'
import { deriveResourceSlots } from './resourceSlots'
import { learnPlaces } from './placeKnowledge'
import { currentSimulationTurn } from './tick/simulationClock'
import { simTurn } from './turnClock'
import { nameTheWorld } from './worldName'
import { asSketch, layOut } from './worldMap/otherWorld'

/** Outsiders whose own world nobody has worked out yet. */
export const strangers = (campaignId: string) => ({ campaignId, isAlive: true, originFamiliarity: 'OUTSIDER' as const, homeWorld: null })

/** False when it could not be worked out just now. Nothing has changed then. */
export async function chartHome(campaignId: string, characterId: string): Promise<boolean> {
  const [campaign, who, elsewhere] = await Promise.all([
    prisma.campaign.findUnique({ where: { id: campaignId }, select: { title: true, universe: true, description: true } }),
    prisma.character.findFirst({
      where: { id: characterId, ...strangers(campaignId) },
      select: { name: true, homeland: true, backstory: true, description: true, locationId: true, location: { select: { name: true, world: true, ownerFactionId: true } } },
    }),
    prisma.location.findMany({ where: { campaignId, world: { not: null } }, select: { id: true, name: true, world: true, mapX: true, mapY: true }, orderBy: { id: 'asc' } }),
  ])
  if (!campaign || !who) return true
  const worlds = [...new Set(elsewhere.map((p) => p.world!))].map((name) => {
    const there = elsewhere.filter((p) => p.world === name && p.mapX !== null && p.mapY !== null)
    const at = asSketch(new Map(there.map((p) => [p.id, { x: p.mapX!, y: p.mapY! }])))
    return { name, places: there.map((p) => ({ name: p.name, ...at.get(p.id)! })) }
  })
  const home = await sketchHome({
    title: campaign.title, universe: campaign.universe || 'Original', description: campaign.description ?? '', worlds, ownName: await nameTheWorld(campaignId),
    character: { name: who.name, homeland: who.homeland, backstory: who.backstory, description: who.description, startsAt: who.location?.name ?? null },
  })
  if (!home) return false

  await prisma.$transaction(async (tx) => {
    // '' is an answer: a stranger to this world's ways, but not from another.
    await tx.character.update({ where: { id: characterId }, data: { homeWorld: home.world ?? '' } })
    const { world } = home
    if (!world) return
    const start = who.location
    if (home.startsThere && who.locationId && start && !start.world && !start.ownerFactionId) {
      // The story opens before they left. That place was put on this map.
      await tx.locationAdjacency.deleteMany({ where: { campaignId, OR: [{ locationAId: who.locationId }, { locationBId: who.locationId }] } })
      await tx.location.update({ where: { id: who.locationId }, data: { world, mapX: null, mapY: null } })
    }
    const taken = new Map((await tx.location.findMany({ where: { campaignId }, select: { id: true, name: true, world: true } })).map((p) => [p.name.toLowerCase(), p]))
    const sketch = new Map<string, { x: number; y: number }>()
    for (const p of home.places) {
      const there = taken.get(p.name.toLowerCase())
      // Somewhere of that name on another world keeps the name.
      if (there) { if (there.world === world) sketch.set(there.id, p); continue }
      const { id } = await tx.location.create({
        data: {
          campaignId, world, name: p.name, description: p.description, locationType: p.type, landmass: p.landmass, region: p.region, terrain: p.terrain, population: p.population,
          resourceSlots: deriveResourceSlots({ name: p.name, description: p.description, locationType: p.type ?? undefined }),
        },
        select: { id: true },
      })
      sketch.set(id, p)
    }
    await layOut(tx, campaignId, world, new Map([...sketch].map(([id, { x, y }]) => [id, { x, y }])))
  }, { timeout: 30_000 })
  await learnPlaces(prisma, campaignId, simTurn(await currentSimulationTurn(campaignId)))
  return true
}

/** Every outsider still without one. How many worlds could not be worked out. */
export async function chartHomes(campaignId: string): Promise<number> {
  const all = await prisma.character.findMany({ where: strangers(campaignId), select: { id: true }, orderBy: { createdAt: 'asc' }, take: 12 })
  let failed = 0
  // One at a time: two from the same world share its map.
  for (const { id } of all) if (!(await chartHome(campaignId, id))) failed++
  return failed
}
