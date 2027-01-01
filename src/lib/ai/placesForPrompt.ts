// What state the known places are in and how far apart they are, in words
// the storyteller can use. No figures, and nothing the party has not found.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { MOST_LAWS, lawsOnTheGround } from '@/lib/game/laws'
import { describeJourney, roadsFrom } from '@/lib/game/journeys'
import { deriveConditionTags } from '@/lib/game/tick/locationConditionTick'
import { resolveWorldTurnHours } from '@/lib/game/tick/pacing'
import { describePrices, supplyOf, type Inflow } from '@/lib/game/scarcity'
import { roadsClosed } from '@/lib/game/terrain'
import { band } from '@/lib/game/tick/types'
import type { SimTurn } from '@/lib/game/turnClock'
import type { AdjacencyEdge } from '@/lib/game/worldGraph'

type Place = Prisma.LocationGetPayload<object>

/** How long people having fled a place is still the talk of it. */
const LATELY = 10
/** How many roads out are worth telling the storyteller about. */
const ROADS_OUT = 8

const CONDITION = {
  ABANDONED: 'destroyed and abandoned',
  RUINED: 'in ruins',
  DAMAGED: 'badly damaged',
  STABLE: null,
  PROSPEROUS: 'thriving',
  CONTESTED: null,
} as const

function describePeople(population: number | null): string | null {
  if (population === null) return null
  if (population <= 10) return 'all but empty of people'
  if (population < 200) return 'home to a small community'
  if (population < 2000) return 'home to many hundreds'
  if (population < 20000) return 'home to thousands'
  return 'crowded, a great city by anyone\'s count'
}

const TERRAIN: Record<string, string> = {
  coast: 'on the coast', island: 'on an island', plains: 'in open country', forest: 'in forest', hills: 'in the hills',
  mountains: 'in the mountains', desert: 'in the desert', swamp: 'in swampland', snow: 'in snowbound country',
  river: 'on a river', underground: 'underground', sky: 'high in the sky',
}

export interface Trade { fromLocationId: string; toLocationId: string; isBlockaded: boolean }

/** Pure. What has become of the trade that should reach a place. `known` is
 *  every place the party has found; a road to anywhere else goes unnamed. */
export function describeTrade(placeId: string, trade: Trade[], known: Map<string, Place>): string | null {
  const mine = trade.filter((t) => t.fromLocationId === placeId || t.toLocationId === placeId)
  const stormy = (id: string) => {
    const place = known.get(id)
    return !!place && roadsClosed(place)
  }
  const shut = mine.filter((t) => t.isBlockaded || stormy(t.fromLocationId) || stormy(t.toLocationId))
  if (shut.length === 0) return null
  const why = shut.some((t) => t.isBlockaded) ? 'not getting through' : 'held up by the weather'
  if (shut.length === mine.length) return `cut off: the trade that supplies it is ${why}, so goods are running short`
  const names = shut.flatMap((t) => known.get(t.fromLocationId === placeId ? t.toLocationId : t.fromLocationId)?.name ?? [])
  return `trade ${names.length > 0 ? `with ${names.join(' and ')}` : 'on one of its roads'} is ${why}`
}

/** Pure. The roads trade reaches a place by, and what has become of each. */
export function inflowsTo(placeId: string, trade: Trade[], known: Map<string, Place>): Inflow[] {
  const here = known.get(placeId)
  return trade.filter((t) => t.fromLocationId === placeId || t.toLocationId === placeId).map((t) => {
    const from = known.get(t.fromLocationId === placeId ? t.toLocationId : t.fromLocationId) ?? null
    return { from, shut: t.isBlockaded ? 'STOPPED' : (here && roadsClosed(here)) || (from && roadsClosed(from)) ? 'WEATHER' : null }
  })
}

/** Pure. One place, as somebody arriving there would find it. */
export function describePlace(place: Place, trade: string | null, fled: boolean): string {
  const [band] = deriveConditionTags(place.conditionScore, false)
  return [
    CONDITION[band],
    describePeople(place.population),
    fled ? 'many of its people have fled lately' : null,
    trade,
  ].filter(Boolean).join('; ')
}

function describeGround(place: Place): string {
  return [place.world ? `on another world, ${place.world}` : null, place.terrain ? TERRAIN[place.terrain] : null, place.region].filter(Boolean).join(', ')
}

export interface PlacesForPrompt {
  /** Places the party is standing in, or on whose ground they are. */
  here: ReadonlySet<string>
  /** The law where the party stands, in words. */
  law: ReadonlyMap<string, string>
  /** What is short and dear where the party stands. */
  prices: ReadonlyMap<string, string>
  state: ReadonlyMap<string, string>
  ground: ReadonlyMap<string, string>
  /** Who in the scene knows a place, where not all of them do. */
  knownTo: ReadonlyMap<string, string>
  /** How long the roads are from where the party is. */
  journeys: string[]
}

const NOWHERE: PlacesForPrompt = { here: new Set(), law: new Map(), prices: new Map(), state: new Map(), ground: new Map(), knownTo: new Map(), journeys: [] }

/** Pure. "Ford is about 2 days on foot, in the hills". */
export function describeJourneys(standing: string[], places: Place[], edges: AdjacencyEdge[], hoursPerStep: number): { here: Set<string>; journeys: string[] } {
  const known = new Map(places.map((p) => [p.id, p]))
  const here = new Set(standing.filter((id) => known.has(id)))
  const journeys = new Map<string, string>()
  for (const id of [...here]) {
    const roads = roadsFrom(id, places, edges)
    if (!roads) continue
    here.add(roads.at.id)
    if (journeys.has(roads.at.id) || roads.steps.size === 0) continue
    const out = [...roads.steps].slice(0, ROADS_OUT).map(([to, steps]) => `${known.get(to)!.name} ${describeJourney(steps * hoursPerStep)}`)
    journeys.set(roads.at.id, `From ${roads.at.name}, on foot: ${out.join('; ')}`)
  }
  return { here, journeys: [...journeys.values()] }
}

export async function loadPlacesForPrompt(
  campaignId: string,
  places: Place[],
  characters: Array<{ id: string; name: string; locationId: string | null }>,
  meta: { worldTurnHours: number | null },
  turn: SimTurn
): Promise<PlacesForPrompt> {
  if (places.length === 0) return NOWHERE
  const [edges, trade, flights, knowledge] = await Promise.all([
    prisma.locationAdjacency.findMany({
      where: { campaignId }, orderBy: { id: 'asc' }, take: 2000,
      select: { locationAId: true, locationBId: true, distance: true },
    }),
    prisma.supplyRoute.findMany({
      where: { campaignId }, orderBy: { id: 'asc' }, take: 500,
      select: { fromLocationId: true, toLocationId: true, isBlockaded: true },
    }),
    prisma.worldEvent.findMany({
      where: { campaignId, type: 'location_population.populationFlight', turnNumber: { gte: turn - LATELY } },
      orderBy: { turnNumber: 'desc' }, take: 100, select: { targetId: true },
    }),
    prisma.placeKnowledge.findMany({
      where: { campaignId, characterId: { in: characters.map((c) => c.id) } },
      orderBy: { id: 'asc' }, take: 5000, select: { characterId: true, locationId: true },
    }),
  ])
  const known = new Map(places.map((p) => [p.id, p]))
  const knows = new Set(knowledge.map((k) => `${k.characterId}:${k.locationId}`))
  // Somebody with nothing written down yet has not started playing.
  const started = characters.filter((c) => knowledge.some((k) => k.characterId === c.id))
  const fled = new Set(flights.map((f) => f.targetId))
  const standing = [...new Set(characters.flatMap((c) => c.locationId ?? []))].sort()
  const { here, journeys } = describeJourneys(standing, places, edges, resolveWorldTurnHours(meta))
  const holders = await prisma.faction.findMany({
    where: { campaignId, isActive: true, id: { in: [...here].flatMap((id) => known.get(id)?.ownerFactionId ?? []) } },
    select: { id: true, name: true, resources: true, isDiscovered: true, laws: { where: { turnRepealed: null }, orderBy: { turnEnacted: 'asc' }, take: MOST_LAWS, select: { kind: true } } },
    take: here.size,
  })
  const lawOf = new Map(holders.map((f) => [f.id, lawsOnTheGround(f.laws.map((l) => l.kind))]))
  const poor = new Map(holders.flatMap((f) => (band(f.resources) === 'LOW' ? [[f.id, f.isDiscovered ? f.name : 'whoever rules it']] : [])))
  return {
    here,
    prices: new Map([...here].flatMap((id) => {
      const place = known.get(id)!
      const prices = describePrices(supplyOf(place, inflowsTo(id, trade, known), poor.get(place.ownerFactionId ?? '') ?? null))
      return prices ? [[id, prices] as const] : []
    })),
    law: new Map([...here].flatMap((id) => {
      const law = lawOf.get(known.get(id)?.ownerFactionId ?? '')
      return law ? [[id, law] as const] : []
    })),
    journeys,
    knownTo: new Map(places.flatMap((p) => {
      const who = started.filter((c) => knows.has(`${c.id}:${p.id}`) || c.locationId === p.id)
      return who.length === started.length ? [] : [[p.id, who.length === 0 ? 'nobody here' : `only ${who.map((c) => c.name).join(' and ')}`] as const]
    })),
    state: new Map(places.map((p) => [p.id, describePlace(p, describeTrade(p.id, trade, known), fled.has(p.id))])),
    ground: new Map(places.map((p) => [p.id, describeGround(p)])),
  }
}
