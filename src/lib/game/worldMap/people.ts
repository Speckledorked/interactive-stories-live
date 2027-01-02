// Who a viewer may see standing at each place on the world map.
//
// Party characters already follow this rule in view.ts: your own people
// always show, and anybody else only where you can see for yourself.
// Known NPCs follow the same rule. A discovered NPC at a place you have
// only heard of is live world state you have not seen.

export interface MapPerson {
  id: string
  name: string
  locationId: string | null
}

export function peopleAtPlace({
  placeId,
  seesPlace,
  ownIds,
  characters,
  npcs,
}: {
  placeId: string
  seesPlace: boolean
  ownIds: ReadonlySet<string>
  characters: MapPerson[]
  npcs: MapPerson[]
}): { here: string[]; npcsHere: string[] } {
  const here = characters
    .filter((c) => c.locationId === placeId && (seesPlace || ownIds.has(c.id)))
    .map((c) => c.name)
  const npcsHere = seesPlace
    ? npcs.filter((n) => n.locationId === placeId).map((n) => n.name)
    : []
  return { here, npcsHere }
}

export interface LastKnownNpc {
  name: string
  how: 'seen' | 'heard'
  when: string
  uncertain: boolean
}

/** NPCs this viewer last knew to be here, for a place they cannot see now. */
export function lastKnownAtPlace({
  placeId,
  seesPlace,
  knownPlaces,
  sightings,
  now,
  when,
}: {
  placeId: string
  seesPlace: boolean
  knownPlaces: ReadonlySet<string>
  sightings: Array<{ name: string; locationId: string; how: string; turnNumber: number; distorted: boolean }>
  now: number
  when: (turn: number, now: number) => string
}): LastKnownNpc[] {
  if (seesPlace || !knownPlaces.has(placeId)) return []
  return sightings
    .filter((s) => s.locationId === placeId)
    .map((s) => ({
      name: s.name,
      how: s.how === 'HEARD' ? 'heard' as const : 'seen' as const,
      when: when(s.turnNumber, now),
      uncertain: s.distorted,
    }))
}

/** Recent changes at a place, already phrased for players. Newest first. */
export function recentAtPlace(
  placeId: string,
  events: Array<{ originLocationId: string | null; text: string }>,
  limit = 3,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const event of events) {
    if (event.originLocationId !== placeId) continue
    if (seen.has(event.text)) continue
    seen.add(event.text)
    out.push(event.text)
    if (out.length >= limit) break
  }
  return out
}
