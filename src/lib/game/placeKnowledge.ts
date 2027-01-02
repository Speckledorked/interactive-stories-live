// What each player character knows of the world's places.
//
// Somebody knows a place by standing in it, by being told of it, by hearing
// news of it, or because everybody has heard of it. What they know is what
// was so when they last saw it or had word, and it stays that way until they
// see it again or fresher word reaches them. Where somebody comes from decides
// what they start with (`startingWith`). People keeping company tell each other
// the news, and a little more of the country each turn.
//
// Location.isDiscovered is still the outer gate: a place the story has not
// revealed is shown to nobody, whatever is written here.

import type { OriginFamiliarity, Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isCampaignAdmin, type CampaignRole } from '@/lib/api/visibility'
import { roadsFrom, standsAlone, type Ground } from './journeys'
import { perceivedConditionScore } from './tick/migrationTick'
import { distancesFrom, type AdjacencyEdge } from './worldGraph'
import { simTurn, type SimTurn } from './turnClock'
import { rememberNpcSightings } from './npcSightings'

type Db = PrismaClient | Prisma.TransactionClient

export interface Belief {
  asOfTurn: number | null
  visited: boolean
  conditionScore: number | null
  population: number | null
  ownerFactionId: string | null
  isContested: boolean
  shutRoutes: string[]
}
export type Beliefs = Map<string, Belief>

interface PlaceNow extends Ground {
  region?: string | null
  world?: string | null
  isDiscovered: boolean
  conditionScore: number
  population: number | null
  ownerFactionId: string | null
  isContested: boolean
}

const BY_NAME: Belief = { asOfTurn: null, visited: false, conditionScore: null, population: null, ownerFactionId: null, isContested: false, shutRoutes: [] }

/** Towns with people in them and ground somebody rules: the places anyone
 *  could name without having been there. Pure. */
export const isCommonKnowledge = (p: PlaceNow): boolean =>
  p.isDiscovered && (p.locationType === null || standsAlone(p)) && (p.ownerFactionId !== null || (p.population ?? 0) > 10)

/** Pure. The fresher of two accounts, remembering having been there. */
export function fresher(a: Belief | undefined, b: Belief): Belief {
  if (!a) return b
  const newer = (b.asOfTurn ?? -1) > (a.asOfTurn ?? -1) ? b : a
  return { ...newer, visited: a.visited || b.visited }
}

/** Pure. Places named outright in what was said. */
export function namedIn(text: string, things: Array<{ id: string; name: string }>): string[] {
  const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  return things.filter(({ name }) => {
    const plain = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    return plain.length > 3 && said.includes(` ${plain} `)
  }).map((p) => p.id)
}

/** Pure. The one the text comes to first, the longer name winning a tie. */
export function firstNamedIn<T extends { id: string; name: string }>(text: string, things: T[]): T | null {
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
  const said = plain(text)
  const named = new Set(namedIn(text, things))
  return things.filter((t) => named.has(t.id))
    .sort((a, b) => said.indexOf(plain(a.name)) - said.indexOf(plain(b.name)) || b.name.length - a.name.length)[0] ?? null
}

/** How far from home, in steps of road, somebody knows the country well. */
const LOCAL = 3
/** How many places somebody learns of from the company they keep in a turn. */
const A_TURN_OF_TALK = 2

/** Pure. Everywhere somebody might mean by where they say they are from: a
 *  place by its name or part of it, or a whole region. */
function fromThere(homeland: string | null, places: PlaceNow[]): string[] {
  const said = homeland?.trim().toLowerCase()
  if (!said || said.length < 4) return []
  const named = namedIn(said, places)
  return named.length > 0 ? named : places.filter((p) => p.name.toLowerCase().includes(said) || p.region?.toLowerCase() === said).map((p) => p.id)
}

export interface Setter {
  originFamiliarity: OriginFamiliarity
  homeland: string | null
  backstory: string | null
  description: string | null
  locationId: string | null
}

/**
 * Pure. What somebody setting out already knows of the world the story is in.
 * Somebody raised here knows their own part of the country well, and the rest
 * of the towns by name. A newcomer knows the towns by name. An outsider knows
 * nothing of it (their own world is `knowsFromHome`). Whoever they are, they
 * know the places in their own past.
 */
export function startingWith(who: Setter, places: PlaceNow[], edges: AdjacencyEdge[], known: (p: PlaceNow, visited: boolean) => Belief, underWay: boolean): Beliefs {
  const start: Beliefs = new Map()
  const open = places.filter((p) => p.isDiscovered && !p.world)
  const past = new Set([...fromThere(who.homeland, open), ...namedIn(`${who.backstory ?? ''} ${who.description ?? ''}`, open)])
  if (who.originFamiliarity !== 'OUTSIDER') for (const p of open) if (isCommonKnowledge(p)) start.set(p.id, BY_NAME)
  if (who.originFamiliarity === 'NATIVE') {
    // Raised where they say, or where their past is, or else where they are.
    const said = fromThere(who.homeland, open)
    for (const id of said.length > 0 ? said : past.size > 0 ? past : who.locationId ? [who.locationId] : []) {
      const home = open.find((p) => p.id === id)
      if (!home) continue
      const far = distancesFrom(edges, roadsFrom(id, places, edges)?.at.id ?? id)
      for (const p of open) {
        const local = (far.get(p.id) ?? Infinity) <= LOCAL || (!!home.region && p.region === home.region)
        // Once there is a story, what the party has dug up is theirs to tell.
        if (local && (!underWay || isCommonKnowledge(p))) start.set(p.id, known(p, false))
      }
    }
  }
  for (const p of open) if (past.has(p.id)) start.set(p.id, known(p, true))
  return start
}

/** Pure. What anybody from another world knows of it, wherever they are now. */
export const knowsFromHome = (homeWorld: string | null, p: PlaceNow): boolean => !!homeWorld && p.world === homeWorld && isCommonKnowledge(p)

export interface News {
  characterId: string
  distorted: boolean
  distortionFlavor: Parameters<typeof perceivedConditionScore>[2]
  event: { turnNumber: number; type: string; targetId: string; newValue: string | null; relatedIds: string[]; originLocationId: string | null }
}

/** Pure. What one piece of news does to what somebody knew. */
export function hear(known: Beliefs, news: News, places: ReadonlyMap<string, PlaceNow>): void {
  const { event } = news
  for (const id of new Set([event.targetId, ...event.relatedIds])) {
    const place = places.get(id)
    if (!place) continue
    const was = known.get(id) ?? BY_NAME
    if (was.asOfTurn !== null && event.turnNumber <= was.asOfTurn) {
      known.set(id, was)
      continue
    }
    const now = { ...was, asOfTurn: event.turnNumber }
    const figure = event.targetId === id ? parseInt(event.newValue ?? '', 10) : NaN
    if (event.type.endsWith('.conditionScore') && !Number.isNaN(figure)) {
      now.conditionScore = Math.max(0, Math.min(100, perceivedConditionScore(figure, news.distorted, news.distortionFlavor)))
    } else if (event.type === 'location_population.population' && !Number.isNaN(figure)) {
      now.population = figure
    } else if (event.type === 'location.supply') {
      const road = event.relatedIds[1]
      now.shutRoutes = [...now.shutRoutes.filter((r) => r !== road), ...(event.newValue === 'CUT' ? [road] : [])]
    } else if (event.type.startsWith('faction.')) {
      // Who fought over it and who came out holding it is the news itself.
      now.ownerFactionId = place.ownerFactionId
      now.isContested = place.isContested
    }
    known.set(id, now)
  }
  const at = event.originLocationId
  if (at && places.has(at) && !known.has(at)) known.set(at, BY_NAME)
}

const COLUMNS = { asOfTurn: true, visited: true, conditionScore: true, population: true, ownerFactionId: true, isContested: true, shutRoutes: true } as const
const same = (a: Belief, b: Belief) => (Object.keys(COLUMNS) as Array<keyof Belief>).every((k) => String(a[k]) === String(b[k]))

/** How far back to look for news not yet taken in. Taking it in twice changes nothing. */
const RECENT_NEWS = 2

/**
 * Bring everybody's knowledge up to this turn. `said` is what the characters
 * in a scene have just been told.
 */
export async function learnPlaces(db: Db, campaignId: string, turn: SimTurn, said?: { text: string; characterIds: string[] }): Promise<void> {
  const [characters, rows, edges, shut] = await Promise.all([
    db.character.findMany({
      where: { campaignId, isAlive: true }, orderBy: { id: 'asc' },
      select: { id: true, locationId: true, originFamiliarity: true, homeland: true, homeWorld: true, backstory: true, description: true, placeKnowledge: { select: { locationId: true, ...COLUMNS } } },
    }),
    db.location.findMany({
      where: { campaignId },
      select: { id: true, name: true, region: true, world: true, locationType: true, isDiscovered: true, conditionScore: true, population: true, ownerFactionId: true, isContested: true },
    }),
    db.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }) as Promise<AdjacencyEdge[]>,
    db.supplyRoute.findMany({ where: { campaignId, isBlockaded: true }, orderBy: { id: 'asc' }, select: { id: true, fromLocationId: true, toLocationId: true } }),
  ])
  if (characters.length === 0 || rows.length === 0) return
  const places = new Map(rows.map((p) => [p.id, p]))
  const seenNow = (p: PlaceNow, visited: boolean): Belief => ({
    asOfTurn: turn, visited, conditionScore: p.conditionScore, population: p.population, ownerFactionId: p.ownerFactionId, isContested: p.isContested,
    shutRoutes: shut.filter((r) => r.fromLocationId === p.id || r.toLocationId === p.id).map((r) => r.id),
  })

  const before = new Map(characters.map((c) => [c.id, new Map(c.placeKnowledge.map(({ locationId, ...b }) => [locationId, b as Belief]))]))
  const after = new Map([...before].map(([id, known]) => [id, new Map(known)]))

  const newcomers = characters.filter((c) => c.placeKnowledge.length === 0)
  if (newcomers.length > 0) {
    // Before anything has been played there is nothing the party found that
    // a local would not know.
    const underWay = (await db.scene.count({ where: { campaignId, sceneResolutionText: { not: null } } })) > 0
    for (const c of newcomers) {
      after.set(c.id, startingWith(c, rows, edges, seenNow, underWay))
    }
  }

  for (const c of characters) {
    const mine = after.get(c.id)!
    const past = `${c.homeland ?? ''} ${c.backstory ?? ''}`
    for (const p of rows) if (!mine.has(p.id) && knowsFromHome(c.homeWorld, p)) mine.set(p.id, seenNow(p, namedIn(past, [p]).length > 0))
  }

  const news = await db.eventWitness.findMany({
    where: { campaignId, characterId: { in: characters.map((c) => c.id) }, turnNumber: { gte: turn - RECENT_NEWS } },
    orderBy: [{ worldEvent: { turnNumber: 'asc' } }, { id: 'asc' }],
    select: {
      characterId: true, distorted: true, distortionFlavor: true,
      worldEvent: { select: { turnNumber: true, type: true, targetId: true, newValue: true, relatedIds: true, originLocationId: true } },
    },
  })
  for (const { characterId, worldEvent: event, ...how } of news) hear(after.get(characterId!)!, { characterId: characterId!, event, ...how }, places)

  if (said) {
    const named = namedIn(said.text, rows)
    for (const id of said.characterIds) for (const at of named) {
      const known = after.get(id)
      if (known && !known.has(at)) known.set(at, BY_NAME)
    }
  }

  const together = new Map<string, string[]>()
  for (const c of characters) {
    const place = c.locationId ? places.get(c.locationId) : undefined
    if (!place) continue
    after.get(c.id)!.set(place.id, seenNow(place, true))
    // Nobody can be in a town's tavern and not see the town.
    const ground = roadsFrom(place.id, rows, edges)?.at
    if (ground && ground.id !== place.id) after.get(c.id)!.set(ground.id, seenNow(places.get(ground.id)!, true))
    together.set(place.id, [...(together.get(place.id) ?? []), c.id])
  }
  // What each of them knew before they got talking, so that nothing goes round
  // the whole company in one breath.
  const told = new Map([...after].map(([id, known]) => [id, new Map(known)]))
  for (const [place, company] of together) {
    const far = company.length > 1 ? distancesFrom(edges, roadsFrom(place, rows, edges)?.at.id ?? place) : new Map<string, number>()
    for (const id of company) {
      const own = after.get(id)!
      const pooled: Beliefs = new Map()
      for (const other of company) if (other !== id) for (const [at, b] of told.get(other)!) pooled.set(at, fresher(pooled.get(at), b))
      const fresh: string[] = []
      for (const [at, b] of pooled) {
        const mine = own.get(at)
        if (mine) own.set(at, { ...fresher(mine, b), visited: mine.visited })
        // Another world is not small talk. Somebody has to bring it up.
        else if ((places.get(at)?.world ?? null) === (places.get(place)?.world ?? null)) fresh.push(at)
      }
      // Nearest first: people talk about where they are.
      fresh.sort((a, b) => (far.get(a) ?? Infinity) - (far.get(b) ?? Infinity) || a.localeCompare(b))
      if (!newcomers.some((c) => c.id === id)) for (const at of fresh.slice(0, A_TURN_OF_TALK)) own.set(at, { ...pooled.get(at)!, visited: false })
    }
  }

  const learned: Prisma.PlaceKnowledgeCreateManyInput[] = []
  const revised: Prisma.PrismaPromise<unknown>[] = []
  for (const [characterId, known] of after) {
    for (const [locationId, b] of known) {
      const was = before.get(characterId)!.get(locationId)
      if (!was) learned.push({ campaignId, characterId, locationId, ...b })
      else if (!same(was, b)) revised.push(db.placeKnowledge.updateMany({ where: { characterId, locationId }, data: b }))
    }
  }
  if (learned.length > 0) await db.placeKnowledge.createMany({ data: learned, skipDuplicates: true })
  for (const write of revised) await write
  await rememberNpcSightings(db, campaignId, turn, characters, rows, edges)
}

/**
 * What one player may be shown of the world's places: what their living
 * characters know between them. Null means everything, which is an admin.
 */
export async function placesKnownTo(campaignId: string, viewer: { userId: string; role: CampaignRole }): Promise<Beliefs | null> {
  if (isCampaignAdmin(viewer.role)) return null
  return whatTheyKnow(campaignId, viewer.userId)
}

export async function whatTheyKnow(campaignId: string, userId: string): Promise<Beliefs> {
  const mine = () => prisma.character.findMany({
    where: { campaignId, userId, isAlive: true }, orderBy: { id: 'asc' },
    select: { placeKnowledge: { where: { location: { isDiscovered: true } }, select: { locationId: true, ...COLUMNS } } },
  })
  let characters = await mine()
  if (characters.some((c) => c.placeKnowledge.length === 0)) {
    const meta = await prisma.worldMeta.findUnique({ where: { campaignId }, select: { simulationTurn: true } })
    await learnPlaces(prisma, campaignId, simTurn(meta?.simulationTurn ?? 0))
    characters = await mine()
  }
  const known: Beliefs = new Map()
  for (const { locationId, ...b } of characters.flatMap((c) => c.placeKnowledge)) known.set(locationId, fresher(known.get(locationId), b))
  if (characters.length > 0) return known
  // Somebody with no character yet knows what anyone would.
  const places = await prisma.location.findMany({ where: { campaignId, isDiscovered: true } })
  return new Map(places.filter(isCommonKnowledge).map((p) => [p.id, BY_NAME]))
}

/** The `where` that keeps a location query to what this viewer knows. */
export const onlyKnown = (known: Beliefs | null) => (known ? { id: { in: [...known.keys()] } } : {})

/** Pure. A place as this viewer believes it to be. */
export function asBelieved<T extends { id: string; conditionScore: number; population?: number | null; ownerFactionId?: string | null; isContested: boolean }>(place: T, known: Beliefs | null): T {
  const b = known?.get(place.id)
  if (!b) return place
  return {
    ...place, conditionScore: b.conditionScore ?? BELIEVED_SOUND, isContested: b.isContested,
    ...('population' in place ? { population: b.population } : {}),
    ...('ownerFactionId' in place ? { ownerFactionId: b.ownerFactionId } : {}),
  }
}
/** With no word of trouble a place is taken to be as places usually are. */
const BELIEVED_SOUND = 60
