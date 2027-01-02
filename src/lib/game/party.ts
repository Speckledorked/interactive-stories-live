// Where the party is and who a scene is still waiting on, worked out from what
// the story page already has. The server settles both for itself; this only
// has to agree with it (see actionSubmission.ts and start-scene/route.ts).

import { canAct, parseHarmState, type HarmLevel } from './harm'

export interface PartyMember {
  id: string
  name: string
  userId: string
  isAlive?: boolean
  harm?: number
  conditions?: unknown
  currentLocation?: string | null
  locationId?: string | null
  description?: string | null
}

interface PartyScene {
  participants?: unknown
  currentExchange?: number | null
  playerActions?: { userId: string; exchangeNumber: number | null }[]
}

interface Roster { characterIds?: string[]; userIds?: string[]; scoped?: boolean }

export const roster = (scene: { participants?: unknown }) => (scene.participants ?? {}) as Roster

// Whether `characterId` may act in `scene` — participants is null for a
// genuinely open scene (anyone can act; membership grows dynamically as
// people do, see scene/route.ts). scoped: true means the GM scoped this
// scene to specific characters at creation (a Character-Focused scene, or
// one half of a split party) — see start-scene/route.ts. Gating on
// `characterIds.length === 0` alone used to misfire here: an open scene's
// participants also becomes a non-empty {characterIds, userIds} object
// the instant its first player acts, which made this return false for
// every OTHER character from then on — they'd see "No Active Scene" and
// start a brand-new one instead of joining the existing one, splitting
// the party into two disconnected stories.
//
// `allActiveScenes` closes a real gap: a split-party/Character-Focused
// scene can be created for a character before that character has ever
// acted in a still-open scene (the open scene's participants stay null
// until someone submits, so the start-scene overlap check sees nothing to
// conflict with). Once that happens, the character is scoped into the new
// scene AND still shown as eligible for the open one — this mirrors
// scene/route.ts's actual submission-time "already in another active
// scene" rejection so the UI doesn't offer an action box that would just
// 400 on submit.
export function canParticipateInScene(scene: PartyScene & { id: string }, characterId: string, allActiveScenes: (PartyScene & { id: string })[] = []): boolean {
  const here = roster(scene)
  if (!here.scoped) {
    return !allActiveScenes.some((other) =>
      other.id !== scene.id && roster(other).scoped && (roster(other).characterIds ?? []).includes(characterId)
    )
  }
  return (here.characterIds ?? []).includes(characterId)
}

/** Whether they can act at all: not down, and nothing holding them. */
export const isAble = (c: { harm?: number | null; conditions?: unknown }): boolean =>
  canAct((c.harm ?? 0) as HarmLevel, parseHarmState(c.conditions).conditions)

/** Who a scene waits for. Whoever is able, or everybody when nobody is. */
export function waitsFor<T extends { harm?: number | null; conditions?: unknown }>(cast: T[]): T[] {
  const able = cast.filter(isAble)
  return able.length > 0 ? able : cast
}

const living = (party: PartyMember[]) => party.filter((c) => c.isAlive !== false)

/** Living characters a new scene could take. An open scene is everybody's, so while one runs nobody is free. */
export function freeCharacters(party: PartyMember[], activeScenes: PartyScene[]): PartyMember[] {
  if (activeScenes.some((s) => !roster(s).scoped)) return []
  const busy = new Set(activeScenes.flatMap((s) => roster(s).characterIds ?? []))
  return living(party).filter((c) => !busy.has(c.id))
}

export interface PlaceGroup { key: string; label: string; characters: PartyMember[] }

/**
 * Free characters by where they stand; somebody with no known whereabouts is
 * left out. Grouped by the resolved place when there is one, because two
 * characters' location text can differ in wording and mean the same spot.
 */
export function groupsByPlace(free: PartyMember[]): PlaceGroup[] {
  const groups = new Map<string, PlaceGroup>()
  for (const c of free) {
    const label = (c.currentLocation ?? '').trim()
    if (!label) continue
    const key = c.locationId || label
    const group = groups.get(key) ?? { key, label, characters: [] }
    group.characters.push(c)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** "A", "A and B", "A, B and C". */
export function inWords(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** One line on who is where, naming only places this viewer knows of or is standing in. */
export function whereEverybodyIs(groups: PlaceGroup[], knownPlaces: { id: string; name: string }[], viewerId?: string): string {
  const known = new Map(knownPlaces.map((p) => [p.id, p.name]))
  return groups.map(({ key, label, characters }) => {
    const place = characters.some((c) => c.userId === viewerId) ? label : known.get(key)
    return `${inWords(characters.map((c) => c.name))} ${characters.length > 1 ? 'are' : 'is'} ${place ? `at ${place}` : 'somewhere else'}.`
  }).join(' ')
}

/** Characters whose player still has to act before the scene moves on. */
export function stillToAct(scene: PartyScene, party: PartyMember[], activeScenes: PartyScene[] = []): PartyMember[] {
  const { scoped, characterIds = [] } = roster(scene)
  const elsewhere = new Set(activeScenes.filter((s) => s !== scene).flatMap((s) => roster(s).characterIds ?? []))
  const needed = waitsFor(living(party).filter((c) => (scoped ? characterIds.includes(c.id) : !elsewhere.has(c.id))))
  const acted = new Set((scene.playerActions ?? [])
    .filter((a) => a.exchangeNumber === (scene.currentExchange ?? 0)).map((a) => a.userId))
  return needed.filter((c) => !acted.has(c.userId))
}
