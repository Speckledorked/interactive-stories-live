// src/lib/game/tick/homecomingTick.ts
//
// The other half of migrationTick. People have always fled a place that was
// falling apart, and nothing ever brought them back, so a town that healed
// stayed empty for good. Once a place is back on its feet, the people who
// left it start coming home.
//
// Two kinds of people, as in migrationTick:
//
//   Background population: PopulationFlightEvent says how many left and
//     where they went. What has come back already is read from this
//     handler's own `location_population.homecoming` events, whose newValue
//     is the number who returned. No reverse flight rows are written:
//     factionTick reads those as an owner losing people to ruin.
//   Named NPCs: whoever fled, and is still in the place they fled to.
//     Somebody who has moved on since has moved on.
//
// Fleeing starts below 25 and coming home starts at 50, so nobody bounces
// between the two.

// roster-exempt: like migrationTick, driven by places. Who came from where
// is a fact about the town, not about who is being simulated this turn.

import { TickContext, TickHandlerResult, WorldChange } from './types'
import { HEARSAY_DOOM_TURNS, NPC_FLED_REASON, VIABLE_THRESHOLD } from './migrationTick'

/** Share of those still away who come home each turn, and the fewest. */
const RETURN_FRACTION = 0.1
const MIN_RETURN = 5
const MAX_NPC_RETURNS_PER_LOCATION = 3
/** A homecoming is news when it begins, not on every day it goes on. */
const HOMECOMING_NEWS_TURNS = 10

export const HOMECOMING_EVENT_TYPE = 'location_population.homecoming'

export interface PastFlight {
  toLocationId: string
  count: number
}

/**
 * Pure: who comes home this turn, and from where. `flights` is oldest
 * first; the first to leave are the first back, which is also how the
 * number already returned is taken off the list. A haven that tracks its
 * population never gives up more people than it has.
 */
export function decideHomecoming(
  flights: PastFlight[],
  alreadyReturned: number,
  populationByHaven: Map<string, number | null>
): { total: number; byHaven: Map<string, number> } {
  let settled = alreadyReturned
  const away: PastFlight[] = []
  for (const flight of flights) {
    const taken = Math.min(settled, flight.count)
    settled -= taken
    if (flight.count > taken) away.push({ toLocationId: flight.toLocationId, count: flight.count - taken })
  }

  const stillAway = away.reduce((sum, f) => sum + f.count, 0)
  let quota = Math.min(stillAway, Math.max(MIN_RETURN, Math.round(stillAway * RETURN_FRACTION)))

  let total = 0
  const byHaven = new Map<string, number>()
  for (const flight of away) {
    if (quota <= 0) break
    const already = byHaven.get(flight.toLocationId) ?? 0
    const population = populationByHaven.get(flight.toLocationId)
    const available = population == null ? Infinity : population - already
    const count = Math.min(quota, flight.count, available)
    if (count <= 0) continue
    byHaven.set(flight.toLocationId, already + count)
    total += count
    quota -= count
  }
  return { total, byHaven }
}

export async function tickHomecoming(ctx: TickContext): Promise<TickHandlerResult> {
  const locations = await ctx.db.location.findMany({
    where: { campaignId: ctx.campaignId, isDiscovered: true },
    select: { id: true, name: true, conditionScore: true, isContested: true, population: true },
    orderBy: { id: 'asc' },
  })
  const safe = locations.filter((l) => l.conditionScore >= VIABLE_THRESHOLD && !l.isContested)
  if (safe.length === 0) return { changes: [] }
  const safeIds = safe.map((l) => l.id)

  const [flights, returns, fledEvents] = await Promise.all([
    ctx.db.populationFlightEvent.findMany({
      where: { campaignId: ctx.campaignId, fromLocationId: { in: safeIds } },
      select: { fromLocationId: true, toLocationId: true, count: true },
      orderBy: [{ turnNumber: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.worldEvent.findMany({
      where: { campaignId: ctx.campaignId, type: HOMECOMING_EVENT_TYPE, targetId: { in: safeIds } },
      select: { targetId: true, newValue: true, turnNumber: true },
    }),
    ctx.db.worldEvent.findMany({
      where: {
        campaignId: ctx.campaignId,
        type: 'npc.currentLocation',
        previousValue: { in: safe.map((l) => l.name) },
        reason: { contains: NPC_FLED_REASON },
        // Whoever left on a rumor may still believe it.
        turnNumber: { lte: ctx.turnNumber - HEARSAY_DOOM_TURNS },
      },
      select: { targetId: true },
    }),
  ])

  const changes: WorldChange[] = []
  const populationById = new Map(locations.map((l) => [l.id, l.population]))
  const nameById = new Map(locations.map((l) => [l.id, l.name]))

  for (const home of safe) {
    if (home.population === null) continue
    const fromHere = flights.filter((f) => f.fromLocationId === home.id)
    if (fromHere.length === 0) continue
    const past = returns.filter((r) => r.targetId === home.id)
    const alreadyReturned = past.reduce((sum, r) => sum + (Number(r.newValue) || 0), 0)

    const { total, byHaven } = decideHomecoming(fromHere, alreadyReturned, populationById)
    if (total === 0) continue

    const moves: Array<[string, number]> = [[home.id, total], ...[...byHaven].map(([id, n]): [string, number] => [id, -n])]
    for (const [id, delta] of moves) {
      const population = populationById.get(id)
      if (population == null) continue // untracked, or gone from the map
      populationById.set(id, population + delta)
      if (!ctx.dryRun) {
        await ctx.db.location.update({ where: { id }, data: { population: population + delta } })
      }
      if (id === home.id) continue
      changes.push({
        entityType: 'LOCATION_POPULATION', entityId: id, entityName: nameById.get(id)!, campaignId: ctx.campaignId,
        field: 'population', previousValue: population, newValue: population + delta,
        reason: `People who sheltered in ${nameById.get(id)} are going home to ${home.name}`,
        significant: false, importance: 'NORMAL', causes: [],
      })
    }

    const isNews = !past.some((r) => r.turnNumber > ctx.turnNumber - HOMECOMING_NEWS_TURNS)
    changes.push({
      entityType: 'LOCATION_POPULATION', entityId: home.id, entityName: home.name, campaignId: ctx.campaignId,
      // newValue is the ledger this handler reads back: how many returned.
      field: 'homecoming', previousValue: '(none)', newValue: total,
      reason: `${home.name} is safe again, and the people who fled it are coming home`,
      significant: isNews, importance: 'NORMAL',
    })
  }

  const fledIds = [...new Set(fledEvents.map((e) => e.targetId))]
  if (fledIds.length === 0) return { changes }

  const [npcs, moves] = await Promise.all([
    ctx.db.nPC.findMany({
      where: { campaignId: ctx.campaignId, isAlive: true, id: { in: fledIds } },
      select: { id: true, name: true, currentLocation: true, importance: true },
      orderBy: { id: 'asc' },
    }),
    ctx.db.worldEvent.findMany({
      where: { campaignId: ctx.campaignId, type: 'npc.currentLocation', targetId: { in: fledIds } },
      select: { targetId: true, previousValue: true, newValue: true, reason: true },
      orderBy: [{ turnNumber: 'desc' }, { createdAt: 'desc' }],
    }),
  ])
  const returnsByHome = new Map<string, number>()
  for (const npc of npcs) {
    const last = moves.find((m) => m.targetId === npc.id)
    if (!last || !last.reason.includes(NPC_FLED_REASON) || last.newValue !== npc.currentLocation) continue
    const home = safe.find((l) => l.name === last.previousValue)
    if (!home) continue
    const soFar = returnsByHome.get(home.id) ?? 0
    if (soFar >= MAX_NPC_RETURNS_PER_LOCATION) continue
    returnsByHome.set(home.id, soFar + 1)

    if (!ctx.dryRun) {
      await ctx.db.nPC.update({ where: { id: npc.id }, data: { locationId: home.id, currentLocation: home.name } })
    }
    changes.push({
      entityType: 'NPC', entityId: npc.id, entityName: npc.name, campaignId: ctx.campaignId,
      field: 'currentLocation', previousValue: last.newValue ?? '(none)', newValue: home.name,
      reason: `${npc.name} has come home to ${home.name}, now that it is safe again`,
      significant: true, importance: npc.importance >= 5 ? 'MAJOR' : 'NORMAL', relatedIds: [home.id],
      causes: [
        { type: 'location_condition.conditionScore', target: [home.id], direction: 'up' },
        { type: 'npc.currentLocation', target: [npc.id] },
      ],
    })
  }

  return { changes }
}
