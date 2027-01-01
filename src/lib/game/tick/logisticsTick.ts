// src/lib/game/tick/logisticsTick.ts
// World Sim #106 — resource infrastructure & logistics networks.
//
// Faction.resources changes today by abstract per-goal deltas only (see
// factionTick.ts's GOAL_DELTAS) — nothing about a faction's actual
// territory affects its wealth. This adds a real, if deliberately simple,
// mechanic: a location tagged with resourceSlots yields its owner a small
// resource gain each tick, but ONLY while it has a working (unblockaded,
// faction-connected) SupplyRoute — owning a resource-rich location deep in
// contested territory doesn't help if nothing can move the goods out.
//
// Deliberately faction-resource-EXTRACTION only, per the decided scope —
// this is not a player-facing merchant/trading layer (see itemValue.ts's
// standing decision against prices/haggling/a shopping system) and must
// not be read as reopening that.
//
// #108 follow-up (this codebase's own architecture audit): SupplyRoute
// rows were never actually created anywhere — no world-updater, no admin
// UI, no seed script ever calls supplyRoute.create. decideExtraction's
// gate could never fire in a real campaign; the mechanic shipped inert.
// This tick now DERIVES routes itself, the same way isBlockaded is
// already synced here rather than written by warTick.ts: each unrouted
// resource location gets connected to the nearest OTHER location the same
// faction owns, using the real adjacency graph (worldGraph.ts) when one
// exists for this campaign, falling back to an arbitrary-but-deterministic
// other owned location when it doesn't — adjacency-AWARE, not
// adjacency-DEPENDENT, matching every other #108 consumer's convention.
// Also closes the gap the original comment named directly: decideExtraction
// used to accept ANY unblockaded route touching the location regardless of
// where its other end went; it now requires that end to be a location the
// SAME faction currently owns — the "reaches the faction's core" check the
// comment said #108 would eventually unlock.
//
// isBlockaded is kept in sync here, each tick, from whichever locations
// are currently the contested prize of an ESCALATING war — the exact same
// war-presence signal tick/locationConditionTick.ts already established
// for #109 — rather than warTick.ts writing to it directly. This keeps
// war resolution's own responsibility (military outcomes) separate from
// this table's, and reuses a proven query instead of threading new
// same-tick plumbing through warTick.ts.

// roster-exempt: goods move over places and roads, whoever holds them, and a
// border law reaches every neighbor.

import { TickContext, TickHandlerResult, WorldChange, band, clamp } from './types'
import { hostileGround } from '../armies'
import { biteOf } from '../terrain'
import { AdjacencyEdge, nearestLocation } from '../worldGraph'
import { isSevereWeather } from './weatherTick'
import { deriveConditionTags } from './locationConditionTick'
import { underLaws } from './politicsTick'
import { bordersOf, enemies, heldAtBorder, neighborsByRoad, tradeFromNeighbors, type Borders } from './borderTrade'
import type { WeatherCondition } from '@prisma/client'

// Small, bounded per-slot gain — same rough scale as other tick deltas
// (GOAL_DELTAS's ENRICH is +4/turn; a worked resource slot adds to that,
// it doesn't dwarf it).
const RESOURCE_GAIN_PER_SLOT = 2

export interface ExtractionLocation {
  locationId: string
  resourceSlots: string[]
  ownerFactionId: string | null
  /**
   * Location.population, or null/undefined when untracked. A tracked
   * population of 10 or fewer means a ghost town: no hands to work the
   * slots, so no yield. Null/undefined keeps the legacy behavior exactly
   * (see the null-vs-0 convention in factionTick.ts).
   */
  population?: number | null
  /**
   * Location.conditionScore, or null/undefined when untracked. Uses the
   * same closed tag vocabulary as deriveConditionTags: ABANDONED ground
   * yields nothing, RUINED ground yields a quarter, DAMAGED ground
   * yields half. Null/undefined keeps the legacy full yield — same
   * null-vs-absent convention as population.
   */
  conditionScore?: number | null
}

export interface SupplyRouteView {
  fromLocationId: string
  toLocationId: string
  isBlockaded: boolean
}

export interface ExtractionDecision {
  locationId: string
  factionId: string
  resourceGain: number
}

/** The other end of `route` relative to `locationId`, or null if `route`
 * doesn't touch `locationId` at all. */
function otherEndOf(route: SupplyRouteView, locationId: string): string | null {
  if (route.fromLocationId === locationId) return route.toLocationId
  if (route.toLocationId === locationId) return route.fromLocationId
  return null
}

/**
 * Any route (blockaded or not) connecting `locationId` to another location
 * the SAME faction currently owns — "the infrastructure exists," independent
 * of whether it's currently usable. This is what decideSupplyRouteCreation
 * checks: a route under blockade needs the siege lifted, not a redundant
 * second route built alongside it every tick until it does.
 */
function hasAnyConnection(
  locationId: string,
  ownerFactionId: string,
  routes: SupplyRouteView[],
  ownerByLocationId: Map<string, string | null>,
  ownedLocationCount: number
): boolean {
  if (ownedLocationCount <= 1) return true
  return routes.some((r) => {
    const otherEnd = otherEndOf(r, locationId)
    return otherEnd !== null && ownerByLocationId.get(otherEnd) === ownerFactionId
  })
}

/**
 * A location has a WORKING route when it's the sole location its faction
 * owns (nothing to connect to — trivially self-sufficient) OR at least one
 * UNBLOCKADED route touches it whose OTHER end is a location the SAME
 * faction currently owns (per ownerByLocationId, so a route left over from
 * a since-changed ownership stops counting the moment that changes, with
 * no separate cleanup needed). This is the gate decideExtraction actually
 * uses — hasAnyConnection above is deliberately looser, for deciding
 * whether new infrastructure needs to be built at all.
 *
 * Severe weather (see isSevereWeather) at EITHER end breaks the route for
 * the tick — caravans don't cross a blizzard pass. Deterministic and
 * threshold-based, not a random failure roll.
 *
 * Exported for warTick.ts: an attacker with no working route to the front
 * bleeds extra attrition. Same predicate, same semantics — overextension
 * is punishable because the route graph says so, not because warTick
 * reimplements it. One deliberate difference: warTick passes
 * `strictForeignFront`, which disables the sole-location shortcut when the
 * front isn't the faction's own ground. A lone home location feeds itself
 * (extraction), but it does not supply an expeditionary army fighting on
 * foreign soil with no route home.
 */
export function hasWorkingRoute(
  locationId: string,
  ownerFactionId: string,
  routes: SupplyRouteView[],
  ownerByLocationId: Map<string, string | null>,
  ownedLocationCount: number,
  weatherByLocationId: Map<string, { condition: WeatherCondition; severity: number }> = new Map(),
  opts?: { strictForeignFront?: boolean }
): boolean {
  const foreignFront =
    opts?.strictForeignFront === true && ownerByLocationId.get(locationId) !== ownerFactionId
  if (ownedLocationCount <= 1 && !foreignFront) return true
  return routes.some((r) => {
    if (r.isBlockaded) return false
    const otherEnd = otherEndOf(r, locationId)
    if (otherEnd === null || ownerByLocationId.get(otherEnd) !== ownerFactionId) return false
    // Either end snowed in or storm-lashed: no supplies move this tick.
    for (const endId of [locationId, otherEnd]) {
      const weather = weatherByLocationId.get(endId)
      if (weather && isSevereWeather(weather.condition, weather.severity)) return false
    }
    return true
  })
}

function countOwnedLocations(locations: ExtractionLocation[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const loc of locations) {
    if (!loc.ownerFactionId) continue
    counts.set(loc.ownerFactionId, (counts.get(loc.ownerFactionId) ?? 0) + 1)
  }
  return counts
}

/**
 * Pure — no DB access. A location yields its owner a resource gain only
 * when it has at least one resource slot, is actually owned, has a
 * non-depopulated population, AND has a working route (see
 * hasWorkingRoute above). `weatherByLocationId` is optional — absent
 * means pre-weather behavior exactly. `population` absent/null likewise
 * means pre-population behavior exactly, and `conditionScore`
 * absent/null likewise means pre-condition behavior exactly.
 */
export function decideExtraction(
  locations: ExtractionLocation[],
  routes: SupplyRouteView[],
  weatherByLocationId: Map<string, { condition: WeatherCondition; severity: number }> = new Map()
): ExtractionDecision[] {
  const decisions: ExtractionDecision[] = []
  const ownerByLocationId = new Map(locations.map((l) => [l.locationId, l.ownerFactionId]))
  const ownedCounts = countOwnedLocations(locations)

  for (const location of locations) {
    if (location.resourceSlots.length === 0) continue
    if (!location.ownerFactionId) continue
    // Ghost towns extract nothing: a tracked population of 10 or fewer
    // means no hands to work the resource slots. Untracked (null/
    // undefined) keeps the legacy yield — same null-vs-0 convention as
    // factionTick's population manpower bonus.
    const population = location.population ?? null
    if (population !== null && population <= 10) continue

    // Damaged ground is picked-over ground: ABANDONED sites yield nothing
    // at all, RUINED sites yield a quarter, DAMAGED sites yield half. The
    // tags are derived, not hardcoded, so "ruined" always means what
    // locationConditionTick says it means (RUINED < 25, DAMAGED < 50 —
    // the same cutoffs this wiring wants). Untracked condition keeps the
    // legacy full yield.
    const condition = location.conditionScore ?? null
    let conditionMultiplier = 1
    if (condition !== null) {
      const tags = deriveConditionTags(condition, false)
      if (tags.includes('ABANDONED')) continue
      if (tags.includes('RUINED')) conditionMultiplier = 0.25
      else if (tags.includes('DAMAGED')) conditionMultiplier = 0.5
    }

    const ownedCount = ownedCounts.get(location.ownerFactionId) ?? 0
    if (!hasWorkingRoute(location.locationId, location.ownerFactionId, routes, ownerByLocationId, ownedCount, weatherByLocationId)) continue

    decisions.push({
      locationId: location.locationId,
      factionId: location.ownerFactionId,
      resourceGain: Math.floor(location.resourceSlots.length * RESOURCE_GAIN_PER_SLOT * conditionMultiplier),
    })
  }

  return decisions
}

export interface SupplyRouteCreation {
  fromLocationId: string
  toLocationId: string
  controllingFactionId: string
}

/**
 * Pure — which new SupplyRoute rows need to exist so that resource
 * locations with no infrastructure at all (per hasAnyConnection — a
 * currently-blockaded route still counts as existing infrastructure, just
 * temporarily unusable, and must NOT trigger building a redundant second
 * route alongside it every tick until the siege lifts) get one: connects
 * each such location to the nearest OTHER location its faction owns via
 * the real adjacency graph, or — when this campaign has no graph data
 * covering that location, or no path exists in it yet — an arbitrary but
 * deterministic other owned location, so the mechanic never silently
 * stalls on a campaign that hasn't had #108's graph backfilled.
 */
export function decideSupplyRouteCreation(
  locations: ExtractionLocation[],
  existingRoutes: SupplyRouteView[],
  edges: AdjacencyEdge[]
): SupplyRouteCreation[] {
  const creations: SupplyRouteCreation[] = []
  const ownerByLocationId = new Map(locations.map((l) => [l.locationId, l.ownerFactionId]))
  const ownedCounts = countOwnedLocations(locations)

  const ownedByFaction = new Map<string, string[]>()
  for (const loc of locations) {
    if (!loc.ownerFactionId) continue
    if (!ownedByFaction.has(loc.ownerFactionId)) ownedByFaction.set(loc.ownerFactionId, [])
    ownedByFaction.get(loc.ownerFactionId)!.push(loc.locationId)
  }

  // #246 (adversarial audit re-pass): same-tick consistency. hasAnyConnection
  // above only ever checks existingRoutes — the routes that existed BEFORE
  // this pass started — so without this, two resource locations owned by
  // the same faction that are each other's nearest neighbor, both starting
  // with no route at all, would each independently decide "I have no
  // connection, connect me to the nearest other owned location" and both
  // pick each other: two SupplyRoute rows for the same pair, created in the
  // same tick. Tracking which locations a creation decided earlier in THIS
  // pass already connects — and skipping a location once it's in this set —
  // closes that, the same "don't let an earlier decision in this pass go
  // unseen by a later one" shape factionTick.ts's #199 fix already uses.
  const connectedThisPass = new Set<string>()

  for (const location of locations) {
    if (location.resourceSlots.length === 0) continue
    if (!location.ownerFactionId) continue
    if (connectedThisPass.has(location.locationId)) continue

    const ownedCount = ownedCounts.get(location.ownerFactionId) ?? 0
    if (hasAnyConnection(location.locationId, location.ownerFactionId, existingRoutes, ownerByLocationId, ownedCount)) continue

    const otherOwned = (ownedByFaction.get(location.ownerFactionId) ?? []).filter((id) => id !== location.locationId)
    if (otherOwned.length === 0) continue

    const nearest = nearestLocation(edges, location.locationId, otherOwned)
    const targetId = nearest ? nearest.locationId : [...otherOwned].sort()[0]

    creations.push({
      fromLocationId: location.locationId,
      toLocationId: targetId,
      controllingFactionId: location.ownerFactionId,
    })
    connectedThisPass.add(location.locationId)
    connectedThisPass.add(targetId)
  }

  return creations
}

export async function tickLogistics(ctx: TickContext): Promise<TickHandlerResult> {
  const locations = await ctx.db.location.findMany({
    where: { campaignId: ctx.campaignId },
    select: { id: true, name: true, resourceSlots: true, ownerFactionId: true, weather: true, weatherSeverity: true, terrain: true, population: true, conditionScore: true },
  })
  if (locations.length === 0) return { changes: [] }

  // weatherTick runs before this handler, so this is this turn's weather —
  // severe weather at either end of a route breaks it (see
  // hasWorkingRoute).
  const weatherByLocationId = new Map(
    locations.map((l) => [l.id, { condition: l.weather, severity: biteOf(l.terrain, l.weatherSeverity) }])
  )

  const [routes, adjacencyRows] = await Promise.all([
    ctx.db.supplyRoute.findMany({
      where: { campaignId: ctx.campaignId },
      select: { id: true, fromLocationId: true, toLocationId: true, isBlockaded: true },
    }),
    // #108: optional input to route creation below — falls back to an
    // arbitrary-but-deterministic other owned location when this is empty
    // or doesn't cover a given resource location, same convention as every
    // other #108 consumer (territory.ts, npcTick.ts).
    ctx.db.locationAdjacency.findMany({
      where: { campaignId: ctx.campaignId },
      select: { locationAId: true, locationBId: true, distance: true },
    }),
  ])

  const extractionLocations = locations.map((l) => ({
    locationId: l.id,
    resourceSlots: l.resourceSlots,
    ownerFactionId: l.ownerFactionId,
    population: l.population,
    conditionScore: l.conditionScore,
  }))

  const routeCreations = decideSupplyRouteCreation(extractionLocations, routes, adjacencyRows as AdjacencyEdge[])
  for (const creation of routeCreations) {
    if (!ctx.dryRun) {
      const created = await ctx.db.supplyRoute.create({
        data: {
          campaignId: ctx.campaignId,
          fromLocationId: creation.fromLocationId,
          toLocationId: creation.toLocationId,
          controllingFactionId: creation.controllingFactionId,
        },
        select: { id: true, fromLocationId: true, toLocationId: true, isBlockaded: true },
      })
      routes.push(created)
    } else {
      // No row to create in a dry run — reflect it in-memory only, so the
      // preview still shows what extraction would look like once this
      // route exists (isBlockaded defaults false, matching the schema).
      routes.push({ id: `dry-run-${creation.fromLocationId}-${creation.toLocationId}`, ...creation, isBlockaded: false } as any)
    }
  }

  // Sync blockade state from wars currently sieging a location — same
  // war-presence signal tickLocationCondition (#109) already reads — and
  // from armies camped on ground an enemy of theirs holds.
  const [escalatingWars, armies, factions] = await Promise.all([
    ctx.db.war.findMany({
      where: { campaignId: ctx.campaignId, status: 'ESCALATING' },
      select: { id: true, contestedLocationId: true, participants: { select: { factionId: true, side: true } } },
    }),
    ctx.db.army.findMany({ where: { campaignId: ctx.campaignId, warId: { not: null }, nextLocationId: null }, select: { factionId: true, warId: true, locationId: true } }),
    ctx.db.faction.findMany({
      where: { campaignId: ctx.campaignId, isActive: true }, orderBy: { id: 'asc' },
      select: { id: true, name: true, resources: true, laws: { where: { turnRepealed: null, kind: { in: ['OPEN_BORDERS', 'CLOSED_BORDERS'] } }, select: { kind: true, turnEnacted: true } } },
    }),
  ])
  const ownerOf = new Map(locations.map((l) => [l.id, l.ownerFactionId]))
  const contestedLocationIds = new Set([
    ...escalatingWars.map((w) => w.contestedLocationId),
    ...armies.filter((a) => hostileGround(a.factionId, ownerOf.get(a.locationId) ?? null, escalatingWars.find((w) => w.id === a.warId)) === 'ENEMY').map((a) => a.locationId),
  ])

  const changes: WorldChange[] = []
  const powers = new Map(factions.map((f) => [f.id, f]))
  const borders = new Map(factions.flatMap((f): Array<[string, Borders]> => {
    const law = bordersOf(f.laws)
    return law ? [[f.id, law]] : []
  }))
  const edges = adjacencyRows as AdjacencyEdge[]
  const tradeNews = (id: string, by: string, how: 'CUT' | 'FLOWING' | 'HELD', reason: string): WorldChange => ({
    entityType: 'FACTION', entityId: id, entityName: powers.get(id)!.name, campaignId: ctx.campaignId, field: 'borderTrade',
    previousValue: 'none', newValue: how, reason, relatedIds: [by], significant: true, importance: 'NORMAL',
  })

  for (const route of routes) {
    const owner = ownerOf.get(route.fromLocationId)
    const wall = owner && powers.has(owner) && owner === ownerOf.get(route.toLocationId) ? heldAtBorder(route, owner, ownerOf, borders, edges) : null
    const fighting = contestedLocationIds.has(route.fromLocationId) || contestedLocationIds.has(route.toLocationId)
    const shouldBeBlockaded = fighting || wall !== null
    if (shouldBeBlockaded === route.isBlockaded) continue
    if (wall && !fighting) {
      changes.push(tradeNews(owner!, wall, 'HELD', `${powers.get(owner!)!.name} cannot get its goods through while ${powers.get(wall)!.name} keeps its borders closed`))
    }
    if (!ctx.dryRun) {
      await ctx.db.supplyRoute.update({ where: { id: route.id }, data: { isBlockaded: shouldBeBlockaded } })
    }
    // Reflect the change locally so decideExtraction below sees this
    // turn's fresh blockade state, not what was read at the top of the
    // handler.
    route.isBlockaded = shouldBeBlockaded
    if (wall) continue
    // The end being fought over is where the goods are stuck. The other is where they are missed.
    const missed = contestedLocationIds.has(route.toLocationId) && !contestedLocationIds.has(route.fromLocationId) ? route.fromLocationId : route.toLocationId
    const from = missed === route.toLocationId ? route.fromLocationId : route.toLocationId
    const name = (id: string) => locations.find((l) => l.id === id)!.name
    changes.push({
      entityType: 'LOCATION', entityId: missed, entityName: name(missed), campaignId: ctx.campaignId, field: 'supply',
      previousValue: shouldBeBlockaded ? 'FLOWING' : 'CUT', newValue: shouldBeBlockaded ? 'CUT' : 'FLOWING',
      reason: shouldBeBlockaded ? `Goods from ${name(from)} no longer reach ${name(missed)} because of the fighting` : `Goods from ${name(from)} are reaching ${name(missed)} again`,
      relatedIds: [from, route.id], significant: true, importance: 'NORMAL',
    })
  }

  // What the neighbors' borders do to everybody else's trade.
  const neighbors = neighborsByRoad(ownerOf, edges)
  const trade = tradeFromNeighbors(neighbors, borders, enemies(escalatingWars))
  // A law from a scene carries the turn before this one.
  for (const f of factions) {
    const law = f.laws.find((l) => l.turnEnacted >= ctx.turnNumber - 1)
    if (!law) continue
    const told = await ctx.db.worldEvent.findMany({
      where: { campaignId: ctx.campaignId, type: 'faction.borderTrade', relatedIds: { has: f.id }, newValue: { in: ['CUT', 'FLOWING'] }, turnNumber: { gte: law.turnEnacted } },
      select: { targetId: true },
    })
    for (const id of neighbors.get(f.id) ?? []) {
      const worth = trade.get(id) ?? 0
      const [shut, theirs] = [law.kind === 'CLOSED_BORDERS', powers.get(id)]
      if (!theirs || told.some((e) => e.targetId === id) || (shut ? worth >= 0 : worth <= 0)) continue
      changes.push(shut
        ? tradeNews(id, f.id, 'CUT', `${theirs.name} has lost the trade it did with ${f.name}, which has closed its borders`)
        : tradeNews(id, f.id, 'FLOWING', `${theirs.name} is doing well out of the trade with ${f.name}, which has opened its borders`))
    }
  }
  for (const [id, worth] of trade) {
    const f = powers.get(id)
    if (!f) continue
    const resources = underLaws(f.resources, worth)
    if (resources === f.resources) continue
    if (!ctx.dryRun) await ctx.db.faction.update({ where: { id }, data: { resources } })
    if (band(resources) === band(f.resources)) continue
    changes.push({
      entityType: 'FACTION', entityId: id, entityName: f.name, campaignId: ctx.campaignId, field: 'resources',
      previousValue: f.resources, newValue: resources,
      reason: worth > 0 ? `${f.name}'s stores have filled on the trade across its neighbors' open borders` : `${f.name}'s stores have run down since its neighbors closed their borders`,
      significant: true, importance: band(resources) === 'LOW' ? 'MAJOR' : 'NORMAL',
      causes: [{ type: 'faction.borderTrade', target: [id], newValue: worth > 0 ? ['FLOWING'] : ['CUT'] }],
    })
  }

  const decisions = decideExtraction(extractionLocations, routes, weatherByLocationId)
  if (decisions.length === 0) return { changes }

  const gainByFaction = new Map<string, number>()
  for (const decision of decisions) {
    gainByFaction.set(decision.factionId, (gainByFaction.get(decision.factionId) ?? 0) + decision.resourceGain)
  }

  for (const [factionId, gain] of gainByFaction) {
    const faction = await ctx.db.faction.findUnique({
      where: { id: factionId },
      select: { id: true, name: true, resources: true, isActive: true },
    })
    if (!faction || !faction.isActive) continue

    const newResources = clamp(faction.resources + gain, 0, 100)
    if (newResources === faction.resources) continue

    if (!ctx.dryRun) {
      await ctx.db.faction.update({ where: { id: factionId }, data: { resources: newResources } })
    }

    changes.push({
      entityType: 'FACTION',
      entityId: faction.id,
      entityName: faction.name,
      campaignId: ctx.campaignId,
      field: 'resources',
      previousValue: faction.resources,
      newValue: newResources,
      reason: `${faction.name}'s worked territory delivers ${gain} resources over its supply lines`,
      causes: [],
      // Routine background income, same significance tier as other small
      // per-tick numeric drifts (weatherTick's severity wobbles,
      // locationConditionTick's peacetime recovery) — not on its own worth
      // a history/RAG entry.
      significant: false,
      importance: 'NORMAL',
    })
  }

  return { changes }
}
