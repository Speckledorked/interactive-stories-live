// The world map as one viewer may see it.
//
// Same fog as everywhere else, and finer: a player sees the places their own
// characters know of, as those characters last saw them or heard of them
// (placeKnowledge.ts). An admin who also plays sees it that way too until
// they ask for everything. Only places and factions they have found. A
// place held by somebody they have not found reads as held by nobody they
// know, and a road or an army that would point at a hidden place does not.

import type { WeatherCondition } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isCampaignAdmin, visibleTo, type CampaignRole } from '@/lib/api/visibility'
import { describeWarMomentum } from '@/lib/ai/qualitativeStats'
import { seatOf } from '../armies'
import { currentSimulationTurn } from '../tick/simulationClock'
import { leadersAt } from '../tick/armyTick'
import { deriveConditionTags, type ConditionTag } from '../tick/locationConditionTick'
import { band } from '../tick/types'
import { isSevereWeather } from '../tick/weatherTick'
import { roadsFrom } from '../journeys'
import { asBelieved, whatTheyKnow } from '../placeKnowledge'
import { shortestPath, type AdjacencyEdge } from '../worldGraph'
import { roadsClosed } from '../terrain'
import { roadsBetween } from './geography'
import { placeOnMap } from './layout'
import { hiddenNames, isWritten, keepOn, namedOn, pictureKey, readNames, type Picture } from './picture'
import { lastKnownAtPlace, peopleAtPlace, recentAtPlace } from './people'
import { rememberNpcSightings, whenKnown } from '../npcSightings'
import { phraseWorldEvent } from '../worldEventPhrasing'

export interface MapPlace {
  id: string
  name: string
  type: string | null
  x: number
  y: number
  holderId: string | null
  contested: boolean
  condition: ConditionTag
  /** 1 to 3, for how big to draw it. */
  size: number
  stormy: WeatherCondition | null
  about: string | null
  /** The world it is on, when that is not the story's own. Each has its own map. */
  world: string | null
  landmass: string | null
  region: string | null
  terrain: string | null
  /** Player characters who are here. */
  here: string[]
  /** Known NPCs standing here, only where this viewer can see for themselves. */
  npcsHere: string[]
  /** NPCs this viewer last saw or heard of here, when they cannot see the place now. */
  npcsLastKnown: Array<{ name: string; how: 'seen' | 'heard'; when: string; uncertain: boolean }>
  /** Recent changes at this place that this viewer has heard of, already phrased. */
  recent: string[]
  /** Where what it says comes from: they are there now, were there once, have
   *  had word of it, or only know there is such a place. */
  known: 'NOW' | 'VISITED' | 'TOLD' | 'NAMED'
  /** Its name is on the map picture right there, so it needs no second one. */
  written: boolean
}
export interface MapRoad { a: string; b: string }
export interface MapTrade { id: string; holderId: string; through: string[]; state: 'OPEN' | 'BLOCKADED' | 'STORM' }
/** A battle not long ago, as it was told. */
export interface MapBattle { placeId: string; says: string }
export interface MapArmy {
  factionId: string
  strength: 'thin' | 'ready' | 'strong'
  at: string
  /** The next place on its way, when it is on a road to one you know. */
  next: string | null
  /** 0 to 1, how far along that road. */
  along: number
  doing: 'HOME' | 'HOLDING' | 'MARCHING' | 'FIGHTING' | 'RETURNING'
  against: string[]
  bound: string | null
}
export interface MapWar { id: string; name: string; attackerId: string; defenderId: string; placeId: string | null; standing: string }
export interface WorldMapView {
  turn: number
  /** What the story's own world is called, if that is known. */
  worldName: string | null
  /** Laid out from the world's own geography, so up really is north. */
  charted: boolean
  /** Whether this viewer may have it laid out afresh. */
  mayRedraw: boolean
  /** For an admin who also plays: whether they may look past their own
   *  character's knowledge, and whether they are. */
  mayLift: boolean
  lifted: boolean
  /** The admin's own map picture, from 0,0 to this size, and what to ask for
   *  it by: it changes when what this viewer may see of it does. */
  picture: { w: number; h: number; key: string } | null
  /** Named waters near places they have found. */
  seas: Array<{ name: string; x: number; y: number }>
  places: MapPlace[]
  roads: MapRoad[]
  trade: MapTrade[]
  armies: MapArmy[]
  battles: MapBattle[]
  wars: MapWar[]
  /** In the order they were founded, which is what their colors go by. */
  factions: Array<{ id: string; name: string }>
}

/** How near a sea is to somewhere they have been before they know its name. */
const SEA_IN_SIGHT = 450

/** Put any place that is not on the map yet onto it, for good. */
async function drawMissing(
  campaignId: string, places: Array<Parameters<typeof drawOneWorld>[1][number] & { world: string | null }>, edges: AdjacencyEdge[], picture: Picture | null
): Promise<boolean> {
  let roadsChanged = false
  for (const world of new Set(places.map((p) => p.world))) {
    const there = places.filter((p) => p.world === world)
    const ids = new Set(there.map((p) => p.id))
    // A map picture is of the story's own world.
    if (await drawOneWorld(campaignId, there, edges.filter((e) => ids.has(e.locationAId) && ids.has(e.locationBId)), world ? null : picture)) roadsChanged = true
  }
  return roadsChanged
}

async function drawOneWorld(
  campaignId: string, places: Array<{ id: string; mapX: number | null; mapY: number | null; landmass: string | null; region: string | null; terrain: string | null; name: string }>, edges: AdjacencyEdge[], picture: Picture | null
): Promise<boolean> {
  let roadsChanged = false
  const placed = new Map(places.flatMap((p) => (p.mapX !== null && p.mapY !== null ? [[p.id, { x: p.mapX, y: p.mapY }] as const] : [])))
  const added = placeOnMap(places.map((p) => p.id), edges, placed)
  for (const p of places) {
    const fitted = added.get(p.id)
    if (!fitted) continue
    const named = picture && namedOn(picture, p.name)
    const spot = named ?? (picture ? keepOn(picture, fitted) : fitted)
    // It is in the same land as the place it is a road from.
    const by = edges
      .flatMap((e) => (e.locationAId === p.id ? [{ id: e.locationBId, far: e.distance }] : e.locationBId === p.id ? [{ id: e.locationAId, far: e.distance }] : []))
      .sort((a, b) => a.far - b.far).flatMap((e) => places.find((o) => o.id === e.id && placed.has(o.id)) ?? [])[0]
    const land = { landmass: p.landmass ?? by?.landmass ?? null, region: p.region ?? by?.region ?? null }
    // Only if nobody else drew it first. Two viewers work out the same spot.
    const { count } = await prisma.location.updateMany({ where: { id: p.id, campaignId, mapX: null }, data: { mapX: spot.x, mapY: spot.y, ...land } })
    Object.assign(p, { mapX: spot.x, mapY: spot.y, ...land })
    if (named && count > 0) {
      // The picture says how far off it really is.
      const roads = roadsBetween(places.flatMap((o) => (o.mapX !== null && o.mapY !== null ? [{ id: o.id, x: o.mapX, y: o.mapY, terrain: o.terrain }] : [])))
        .filter((r) => r.locationAId === p.id || r.locationBId === p.id)
      if (roads.length > 0) {
        await prisma.$transaction([
          prisma.locationAdjacency.deleteMany({ where: { campaignId, OR: [{ locationAId: p.id }, { locationBId: p.id }] } }),
          prisma.locationAdjacency.createMany({ data: roads.map((r) => ({ campaignId, ...r })), skipDuplicates: true }),
        ])
        roadsChanged = true
      }
    }
  }
  return roadsChanged
}

/** How many turns a battle is marked on the map for. */
const LATELY = 8

export interface Viewer { userId: string; role: CampaignRole; everything?: boolean }

export async function worldMapFor(campaignId: string, { userId, role, everything }: Viewer): Promise<WorldMapView> {
  const own = await prisma.character.findMany({ where: { campaignId, userId, isAlive: true }, select: { id: true, name: true, locationId: true } })
  const mayLift = isCampaignAdmin(role) && own.length > 0
  const lifted = isCampaignAdmin(role) && (own.length === 0 || !!everything)
  const beliefs = lifted ? null : await whatTheyKnow(campaignId, userId)
  if (!lifted && own.length > 0) {
    const [placesNow, edgesNow] = await Promise.all([
      prisma.location.findMany({ where: { campaignId }, select: { id: true, name: true, locationType: true, isDiscovered: true } }),
      prisma.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    ])
    await rememberNpcSightings(prisma, campaignId, await currentSimulationTurn(campaignId), own, placesNow, edgesNow)
  }
  const [turn, campaign, truth, found, factions, drawnEdges, routes, armies, wars, characters, npcs, leaderAt, heard, leads] = await Promise.all([
    currentSimulationTurn(campaignId),
    prisma.campaign.findUnique({ where: { id: campaignId }, select: { mapSeas: true, mapPicture: true, worldName: true } }),
    prisma.location.findMany({
      where: { campaignId },
      select: {
        id: true, name: true, locationType: true, description: true, world: true, landmass: true, region: true, terrain: true, mapX: true, mapY: true, ownerFactionId: true, isContested: true,
        conditionScore: true, population: true, weather: true, weatherSeverity: true,
      },
      orderBy: { id: 'asc' },
    }),
    prisma.location.findMany({ where: { campaignId, ...visibleTo('location', role) }, select: { id: true } }),
    prisma.faction.findMany({
      where: { campaignId, isActive: true, ...visibleTo('faction', role) },
      select: { id: true, name: true, military: true, armyOrderId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    prisma.supplyRoute.findMany({ where: { campaignId }, select: { id: true, fromLocationId: true, toLocationId: true, isBlockaded: true } }),
    prisma.army.findMany({ where: { campaignId } }),
    prisma.war.findMany({
      where: { campaignId, status: 'ESCALATING' },
      select: {
        id: true, name: true, attackerFactionId: true, defenderFactionId: true, contestedLocationId: true, momentum: true, startedTurn: true,
        participants: { select: { factionId: true, side: true } },
      },
    }),
    prisma.character.findMany({ where: { campaignId, isAlive: true, locationId: { not: null } }, select: { id: true, name: true, locationId: true }, orderBy: { name: 'asc' } }),
    prisma.nPC.findMany({
      where: { campaignId, isAlive: true, locationId: { not: null }, ...visibleTo('npc', lifted ? role : 'PLAYER') },
      select: { id: true, name: true, locationId: true },
      orderBy: { name: 'asc' },
    }),
    leadersAt(prisma, campaignId),
    lifted ? [] : prisma.worldEvent.findMany({
      where: {
        campaignId, type: { in: ['faction.warDeclared', 'faction.warJoined', 'faction.armyArrived'] },
        witnesses: { some: { characterId: { in: own.map((c) => c.id) } } },
      },
      select: { type: true, targetId: true, relatedIds: true, turnNumber: true },
    }),
    prisma.faction.findMany({ where: { campaignId, leaderCharacterId: { in: own.map((c) => c.id) } }, select: { id: true } }),
  ])
  const fought = await prisma.worldEvent.findMany({
    where: {
      campaignId, type: 'faction.battle', originLocationId: { not: null }, turnNumber: { gte: turn - LATELY },
      // Word of it that came to them garbled is not something to draw.
      ...(lifted ? {} : { witnesses: { some: { characterId: { in: own.map((c) => c.id) }, distorted: false } } }),
    },
    orderBy: [{ turnNumber: 'desc' }, { id: 'asc' }], take: 40,
    select: { targetId: true, relatedIds: true, originLocationId: true, reason: true },
  })
  const lately = await prisma.worldEvent.findMany({
    where: {
      campaignId, originLocationId: { not: null }, significant: true, turnNumber: { gte: turn - LATELY },
      ...(lifted ? {} : { witnesses: { some: { characterId: { in: own.map((c) => c.id) }, distorted: false } } }),
    },
    orderBy: [{ turnNumber: 'desc' }, { id: 'asc' }], take: 60,
    select: { originLocationId: true, type: true, targetName: true, previousValue: true, newValue: true },
  })
  const recentEvents = lately.flatMap((e) => {
    const phrased = phraseWorldEvent(e)
    return phrased ? [{ originLocationId: e.originLocationId, text: phrased.text }] : []
  })
  const sightings = lifted || own.length === 0 ? [] : (await prisma.npcSighting.findMany({
    where: { campaignId, characterId: { in: own.map((c) => c.id) }, npc: { isDiscovered: true, isAlive: true } },
    select: { locationId: true, how: true, turnNumber: true, distorted: true, npc: { select: { name: true } } },
  })).map((s) => ({ name: s.npc.name, locationId: s.locationId, how: s.how, turnNumber: s.turnNumber, distorted: s.distorted }))
  const picture: Picture | null = campaign?.mapPicture ? { ...campaign.mapPicture, names: readNames(campaign.mapPicture.names) } : null
  const edges = await drawMissing(campaignId, truth, drawnEdges, picture)
    ? await prisma.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } })
    : drawnEdges

  // The places as they are, or as this viewer believes them to be.
  const places = truth.map((p) => asBelieved(p, beliefs))
  const known = new Set(found.filter((l) => !beliefs || beliefs.has(l.id)).map((l) => l.id))
  // Where they can see for themselves: where they stand, and the town it is in.
  const standing = new Set(own.flatMap((c) => (c.locationId ? [c.locationId, roadsFrom(c.locationId, truth, edges)?.at.id ?? c.locationId] : [])))
  const sees = (id: string | null) => lifted || (!!id && standing.has(id))
  const led = new Set(leads.map((f) => f.id))
  const powers = new Map(factions.map((f) => [f.id, f]))
  const at = new Map(places.map((p) => [p.id, p]))
  const seen = (id: string | null): string | null => (id && known.has(id) ? id : null)
  const closed = (id: string) => sees(id) && roadsClosed(at.get(id)!)
  const stormy = (id: string) => sees(id) && isSevereWeather(at.get(id)!.weather, at.get(id)!.weatherSeverity)
  const people = places.map((p) => p.population ?? 0).sort((a, b) => a - b)
  const share = (n: number) => people.filter((p) => p <= n).length / people.length

  const shut = (r: { id: string; isBlockaded: boolean; fromLocationId: string; toLocationId: string }) => {
    if (!beliefs || sees(r.fromLocationId) || sees(r.toLocationId)) return r.isBlockaded
    return [r.fromLocationId, r.toLocationId].some((id) => beliefs.get(id)?.shutRoutes.includes(r.id))
  }
  /** They were there, they run one side of it, or word of it has reached them. */
  const knowsOf = (w: (typeof wars)[number]) => {
    const sides = w.participants.map((p) => p.factionId)
    return sees(w.contestedLocationId) || sides.some((id) => led.has(id)) ||
      heard.some((e) => e.turnNumber >= w.startedTurn && sides.includes(e.targetId) && e.relatedIds.some((id) => sides.includes(id)))
  }
  const talkedOf = wars.filter(knowsOf)

  const trade: MapTrade[] = []
  for (const r of routes) {
    const from = at.get(r.fromLocationId)
    const to = at.get(r.toLocationId)
    // Goods only move between two places the same faction holds.
    if (!from || !to || !from.ownerFactionId || from.ownerFactionId !== to.ownerFactionId) continue
    if (!powers.has(from.ownerFactionId) || !known.has(from.id) || !known.has(to.id)) continue
    const path = shortestPath(edges, from.id, to.id)?.path
    trade.push({
      id: r.id, holderId: from.ownerFactionId,
      through: path?.every((id) => known.has(id)) ? path : [from.id, to.id],
      state: shut(r) ? 'BLOCKADED' : closed(from.id) || closed(to.id) ? 'STORM' : 'OPEN',
    })
  }

  const armyOf = new Map(armies.map((a) => [a.factionId, a]))
  const hosts: MapArmy[] = []
  for (const f of factions) {
    const strength = ({ LOW: 'thin', MEDIUM: 'ready', HIGH: 'strong' } as const)[band(f.military)]
    const home = seatOf(f.id, places, leaderAt.get(f.id) ?? null)
    const army = armyOf.get(f.id)
    if (!army) {
      if (seen(home) && at.get(home!)!.ownerFactionId === f.id) {
        hosts.push({ factionId: f.id, strength, at: home!, next: null, along: 0, doing: 'HOME', against: [], bound: null })
      }
      continue
    }
    if (!known.has(army.locationId)) continue
    const arrived = heard.some((e) => e.type === 'faction.armyArrived' && e.targetId === f.id && e.turnNumber === army.turnArrived)
    if (!sees(army.locationId) && !sees(army.nextLocationId) && !led.has(f.id) && !arrived) continue
    const war = wars.find((w) => w.id === army.warId)
    const side = war?.participants.find((p) => p.factionId === f.id)?.side
    const next = seen(army.nextLocationId)
    const holding = army.turnArrived === null && !army.nextLocationId && f.armyOrderId === army.locationId
    // Where it has been told to go is between it and whoever leads it.
    const sent = f.armyOrderId && (lifted || led.has(f.id)) ? seen(f.armyOrderId) : null
    hosts.push({
      factionId: f.id, strength, at: army.locationId, next,
      along: next && army.roadLength > 0 ? 1 - army.roadLeft / army.roadLength : 0,
      doing: !war ? 'RETURNING' : holding ? 'HOLDING' : army.turnArrived !== null ? 'FIGHTING' : 'MARCHING',
      against: (war?.participants ?? []).filter((p) => p.side !== side).flatMap((p) => powers.get(p.factionId)?.name ?? []),
      bound: f.armyOrderId ? sent : seen(war ? war.contestedLocationId ?? seatOf(war.defenderFactionId, places, leaderAt.get(war.defenderFactionId) ?? null) : home),
    })
  }

  // The latest fight at each place, by whoever they know, where they know.
  const battles = fought
    .filter((b, i) => fought.findIndex((o) => o.originLocationId === b.originLocationId) === i)
    .filter((b) => known.has(b.originLocationId!) && powers.has(b.targetId) && b.relatedIds.every((id) => powers.has(id) || known.has(id)))
    .map((b) => ({ placeId: b.originLocationId!, says: b.reason }))

  return {
    turn,
    worldName: campaign?.worldName || null,
    charted: Array.isArray(campaign?.mapSeas),
    mayRedraw: role === 'ADMIN',
    mayLift, lifted,
    picture: picture && {
      w: picture.width * picture.scale, h: picture.height * picture.scale,
      key: pictureKey(campaign!.mapPicture!.url, lifted, lifted ? [] : [
        places.map((p) => [known.has(p.id), p.mapX, p.mapY]), hiddenNames(picture, places.filter((p) => known.has(p.id)).map((p) => p.name)).length,
      ]),
    },
    seas: ((campaign?.mapSeas ?? []) as unknown as WorldMapView['seas'])
      .filter((s) => places.some((p) => !p.world && known.has(p.id) && Math.hypot(p.mapX! - s.x, p.mapY! - s.y) < SEA_IN_SIGHT)),
    places: places.filter((p) => known.has(p.id)).map((p) => ({
      id: p.id, name: p.name, type: p.locationType, x: p.mapX!, y: p.mapY!,
      holderId: p.ownerFactionId && powers.has(p.ownerFactionId) ? p.ownerFactionId : null,
      contested: p.isContested, condition: deriveConditionTags(p.conditionScore, false)[0],
      size: !p.population ? 1 : share(p.population) > 0.8 ? 3 : share(p.population) > 0.4 ? 2 : 1,
      about: p.description, world: p.world, landmass: p.landmass, region: p.region, terrain: p.terrain,
      stormy: stormy(p.id) ? p.weather : null,
      ...peopleAtPlace({
        placeId: p.id, seesPlace: sees(p.id), ownIds: new Set(own.map((o) => o.id)),
        characters, npcs,
      }),
      npcsLastKnown: lastKnownAtPlace({
        placeId: p.id, seesPlace: sees(p.id) || lifted, knownPlaces: known,
        sightings: sightings.filter((s) => s.locationId === p.id),
        now: turn, when: whenKnown,
      }),
      recent: recentAtPlace(p.id, recentEvents),
      known: sees(p.id) ? 'NOW' : beliefs?.get(p.id)?.asOfTurn == null ? 'NAMED' : beliefs.get(p.id)!.visited ? 'VISITED' : 'TOLD',
      written: picture !== null && !p.world && isWritten(picture, p.name, { x: p.mapX!, y: p.mapY! }),
    })),
    roads: edges.filter((e) => known.has(e.locationAId) && known.has(e.locationBId)).map((e) => ({ a: e.locationAId, b: e.locationBId })),
    trade, armies: hosts, battles,
    wars: talkedOf.filter((w) => powers.has(w.attackerFactionId) && powers.has(w.defenderFactionId)).map((w) => ({
      id: w.id, name: w.name, attackerId: w.attackerFactionId, defenderId: w.defenderFactionId,
      placeId: seen(w.contestedLocationId), standing: describeWarMomentum(w.momentum),
    })),
    factions: factions.map(({ id, name }) => ({ id, name })),
  }
}
