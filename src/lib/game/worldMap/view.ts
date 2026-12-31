// The world map as one viewer may see it.
//
// Same fog as everywhere else: only places and factions they have found. A
// place held by somebody they have not found reads as held by nobody they
// know, and a road or an army that would point at a hidden place does not.

import type { WeatherCondition } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { visibleTo, type CampaignRole } from '@/lib/api/visibility'
import { describeWarMomentum } from '@/lib/ai/qualitativeStats'
import { seatOf } from '../armies'
import { currentSimulationTurn } from '../tick/simulationClock'
import { leadersAt } from '../tick/armyTick'
import { deriveConditionTags, type ConditionTag } from '../tick/locationConditionTick'
import { band } from '../tick/types'
import { isSevereWeather } from '../tick/weatherTick'
import { shortestPath, type AdjacencyEdge } from '../worldGraph'
import { placeOnMap } from './layout'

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
  /** Player characters who are here. */
  here: string[]
}
export interface MapRoad { a: string; b: string }
export interface MapTrade { id: string; holderId: string; through: string[]; state: 'OPEN' | 'BLOCKADED' | 'STORM' }
export interface MapArmy {
  factionId: string
  strength: 'thin' | 'ready' | 'strong'
  at: string
  /** The next place on its way, when it is on a road to one you know. */
  next: string | null
  /** 0 to 1, how far along that road. */
  along: number
  doing: 'HOME' | 'MARCHING' | 'FIGHTING' | 'RETURNING'
  against: string[]
  bound: string | null
}
export interface MapWar { id: string; name: string; attackerId: string; defenderId: string; placeId: string | null; standing: string }
export interface WorldMapView {
  turn: number
  places: MapPlace[]
  roads: MapRoad[]
  trade: MapTrade[]
  armies: MapArmy[]
  wars: MapWar[]
  /** In the order they were founded, which is what their colors go by. */
  factions: Array<{ id: string; name: string }>
}

/** Put any place that is not on the map yet onto it, for good. */
async function drawMissing(
  campaignId: string, places: Array<{ id: string; mapX: number | null; mapY: number | null }>, edges: AdjacencyEdge[]
): Promise<void> {
  const placed = new Map(places.flatMap((p) => (p.mapX !== null && p.mapY !== null ? [[p.id, { x: p.mapX, y: p.mapY }] as const] : [])))
  const added = placeOnMap(places.map((p) => p.id), edges, placed)
  for (const p of places) {
    const spot = added.get(p.id)
    if (!spot) continue
    // Only if nobody else drew it first. Two viewers work out the same spot.
    await prisma.location.updateMany({ where: { id: p.id, campaignId, mapX: null }, data: { mapX: spot.x, mapY: spot.y } })
    p.mapX = spot.x
    p.mapY = spot.y
  }
}

export async function worldMapFor(campaignId: string, role: CampaignRole): Promise<WorldMapView> {
  const [turn, places, found, factions, edges, routes, armies, wars, characters, leaderAt] = await Promise.all([
    currentSimulationTurn(campaignId),
    prisma.location.findMany({
      where: { campaignId },
      select: {
        id: true, name: true, locationType: true, mapX: true, mapY: true, ownerFactionId: true, isContested: true,
        conditionScore: true, population: true, weather: true, weatherSeverity: true,
      },
      orderBy: { id: 'asc' },
    }),
    prisma.location.findMany({ where: { campaignId, ...visibleTo('location', role) }, select: { id: true } }),
    prisma.faction.findMany({
      where: { campaignId, isActive: true, ...visibleTo('faction', role) },
      select: { id: true, name: true, military: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    prisma.supplyRoute.findMany({ where: { campaignId }, select: { id: true, fromLocationId: true, toLocationId: true, isBlockaded: true } }),
    prisma.army.findMany({ where: { campaignId } }),
    prisma.war.findMany({
      where: { campaignId, status: 'ESCALATING' },
      select: {
        id: true, name: true, attackerFactionId: true, defenderFactionId: true, contestedLocationId: true, momentum: true,
        participants: { select: { factionId: true, side: true } },
      },
    }),
    prisma.character.findMany({ where: { campaignId, isAlive: true, locationId: { not: null } }, select: { name: true, locationId: true }, orderBy: { name: 'asc' } }),
    leadersAt(prisma, campaignId),
  ])
  await drawMissing(campaignId, places, edges)

  const known = new Set(found.map((l) => l.id))
  const powers = new Map(factions.map((f) => [f.id, f]))
  const at = new Map(places.map((p) => [p.id, p]))
  const seen = (id: string | null): string | null => (id && known.has(id) ? id : null)
  const stormy = (id: string) => isSevereWeather(at.get(id)!.weather, at.get(id)!.weatherSeverity)
  const people = places.map((p) => p.population ?? 0).sort((a, b) => a - b)
  const share = (n: number) => people.filter((p) => p <= n).length / people.length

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
      state: r.isBlockaded ? 'BLOCKADED' : stormy(from.id) || stormy(to.id) ? 'STORM' : 'OPEN',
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
    const war = wars.find((w) => w.id === army.warId)
    const side = war?.participants.find((p) => p.factionId === f.id)?.side
    const next = seen(army.nextLocationId)
    hosts.push({
      factionId: f.id, strength, at: army.locationId, next,
      along: next && army.roadLength > 0 ? 1 - army.roadLeft / army.roadLength : 0,
      doing: !war ? 'RETURNING' : army.turnArrived !== null ? 'FIGHTING' : 'MARCHING',
      against: (war?.participants ?? []).filter((p) => p.side !== side).flatMap((p) => powers.get(p.factionId)?.name ?? []),
      bound: seen(war ? war.contestedLocationId ?? seatOf(war.defenderFactionId, places, leaderAt.get(war.defenderFactionId) ?? null) : home),
    })
  }

  return {
    turn,
    places: places.filter((p) => known.has(p.id)).map((p) => ({
      id: p.id, name: p.name, type: p.locationType, x: p.mapX!, y: p.mapY!,
      holderId: p.ownerFactionId && powers.has(p.ownerFactionId) ? p.ownerFactionId : null,
      contested: p.isContested, condition: deriveConditionTags(p.conditionScore, false)[0],
      size: !p.population ? 1 : share(p.population) > 0.8 ? 3 : share(p.population) > 0.4 ? 2 : 1,
      stormy: stormy(p.id) ? p.weather : null,
      here: characters.filter((c) => c.locationId === p.id).map((c) => c.name),
    })),
    roads: edges.filter((e) => known.has(e.locationAId) && known.has(e.locationBId)).map((e) => ({ a: e.locationAId, b: e.locationBId })),
    trade, armies: hosts,
    wars: wars.filter((w) => powers.has(w.attackerFactionId) && powers.has(w.defenderFactionId)).map((w) => ({
      id: w.id, name: w.name, attackerId: w.attackerFactionId, defenderId: w.defenderFactionId,
      placeId: seen(w.contestedLocationId), standing: describeWarMomentum(w.momentum),
    })),
    factions: factions.map(({ id, name }) => ({ id, name })),
  }
}
