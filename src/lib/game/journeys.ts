// How long it takes a player character to get somewhere. Pure.
//
// One step of distance on the world's roads is one world turn of walking,
// which is what armies, news and everybody else in the simulation get
// (armies.ts `march`). A room, a tavern or a street is not a journey: it
// stands on the ground of the nearest place that is one.

import { distancesFrom, type AdjacencyEdge } from './worldGraph'
import { hasSky } from './tick/weatherTick'

const WITHIN_A_PLACE = /\b(inn|tavern|building|room|house|home|shop|store|hall|street|alley|square|market|district|quarter|gate|floor|office|apartment|bar|club|chamber|courtyard|garden|temple|church|shrine|other|unknown)\b/i

/** Underground, but somewhere people travel to. */
const WORTH_THE_TRIP = /\b(dungeon|ruins?|caves?|cavern|mine|tomb|crypt|lair)\b/i

export interface Ground { id: string; name: string; locationType: string | null }

/** Whether going there is a journey, or only crossing the street. Anything
 *  nobody has said the kind of is taken to be nearby. */
export function standsAlone(place: Ground): boolean {
  if (!place.locationType) return false
  return WORTH_THE_TRIP.test(place.locationType) || (!WITHIN_A_PLACE.test(place.locationType) && hasSky(place))
}

/** How far every place that stands alone is from here, by road. */
export function roadsFrom(fromId: string, places: Ground[], edges: AdjacencyEdge[]): { at: Ground; steps: Map<string, number> } | null {
  const byId = new Map(places.map((p) => [p.id, p]))
  const from = byId.get(fromId)
  if (!from) return null
  const alone = (steps: Map<string, number>) =>
    [...steps].filter(([id]) => byId.has(id) && standsAlone(byId.get(id)!)).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
  const near = standsAlone(from) ? null : alone(distancesFrom(edges, fromId))[0]
  if (near === undefined) return null
  const at = near ? byId.get(near[0])! : from
  return { at, steps: new Map(alone(distancesFrom(edges, at.id)).filter(([id]) => id !== at.id)) }
}

/** A hard rider covers in one day what a walker does in two. */
const AT_THE_FASTEST = 0.5

/** The fewest hours that could have gone by for these moves to have happened. */
export function hoursOnTheRoad(moves: Array<{ from: string; to: string }>, places: Ground[], edges: AdjacencyEdge[], hoursPerStep: number): number {
  return Math.max(0, ...moves.map(({ from, to }) => {
    if (from === to) return 0
    const start = roadsFrom(from, places, edges)
    const end = roadsFrom(to, places, edges)
    if (!start || !end) return 0
    return Math.ceil((start.steps.get(end.at.id) ?? 0) * hoursPerStep * AT_THE_FASTEST)
  }))
}

/** "about two days", for a length of time on foot. */
export function describeJourney(hours: number): string {
  if (hours < 5) return 'a few hours'
  if (hours < 18) return 'most of a day'
  const days = Math.max(1, Math.round(hours / 24))
  return days === 1 ? 'about a day' : `about ${days} days`
}
