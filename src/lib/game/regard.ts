// src/lib/game/regard.ts
//
// What one person has come to think of one player character, and why.
//
// Character.relationships has always held four meters per NPC. It never held
// a reason: the scene's own explanation was logged and dropped, so an NPC
// could dislike somebody without anyone, narrator included, being able to
// say what for. Each entry now also keeps the few things that weighed most.
//
// Pure, no DB access. The meters and the reasons are GM-side: see
// withoutHiddenFeelings for the boundary.

import { clamp } from './tick/types'

export interface Memory {
  text: string
  /** How far it moved them, warm positive and cold negative. */
  weight: number
}

export interface RegardEntry {
  trust: number
  tension: number
  respect: number
  fear: number
  /** What it rests on, heaviest first. Absent on entries older than this. */
  why?: Memory[]
  /** Who they have already told, as `<factionId>:<warm|cold>`. */
  told?: string[]
}

export type RegardMap = Record<string, RegardEntry>

/** Where a feeling is strong enough to act on. */
export const STRONG_FEELING = 25

/** At this much fear a person keeps a grievance to themselves. */
export const TOO_AFRAID_TO_TALK = 50

const MAX_MEMORIES = 3
const MAX_MEMORY_CHARS = 160
const MAX_FEELINGS_IN_PROMPT = 12

export function regardMap(raw: unknown): RegardMap {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as RegardMap) : {}
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** Net goodwill: the same sum relationshipModifier puts on a roll. */
export function regard(entry: Partial<RegardEntry> | null | undefined): number {
  return num(entry?.trust) + num(entry?.respect) - num(entry?.tension)
}

export function feelsStrongly(entry: Partial<RegardEntry> | null | undefined): boolean {
  return Math.abs(regard(entry)) >= STRONG_FEELING || num(entry?.fear) >= TOO_AFRAID_TO_TALK
}

/** Move the meters, and remember why if it is among what weighed most. */
export function feel(
  entry: Partial<RegardEntry> | undefined,
  delta: Partial<Pick<RegardEntry, 'trust' | 'tension' | 'respect' | 'fear'>>,
  reason: string
): RegardEntry {
  const meter = (key: 'trust' | 'tension' | 'respect' | 'fear') =>
    clamp(num(entry?.[key]) + num(delta[key]), -100, 100)
  const next: RegardEntry = {
    ...entry,
    trust: meter('trust'),
    tension: meter('tension'),
    respect: meter('respect'),
    fear: meter('fear'),
  }

  const text = reason.trim().slice(0, MAX_MEMORY_CHARS)
  // Fear alone is not affection, so it weighs as a cold memory.
  const weight = regard(delta) || -num(delta.fear)
  if (text && weight !== 0) {
    next.why = [{ text, weight }, ...(entry?.why ?? [])]
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
      .slice(0, MAX_MEMORIES)
  }
  return next
}

/** What best explains how they feel now, if anything on record does. */
export function mainReason(entry: RegardEntry): string | undefined {
  const direction = Math.sign(regard(entry))
  return entry.why?.find((m) => Math.sign(m.weight) === direction)?.text
}

/**
 * How much a person matters to the story, given how strongly they feel about
 * a character in it. Somebody you have wronged or helped enough stops being
 * scenery without the storyteller having to call any one moment major.
 */
export function importanceForRegard(entry: RegardEntry): number {
  const strength = Math.abs(regard(entry))
  if (strength >= 110) return 4
  if (strength >= 60) return 3
  return strength >= STRONG_FEELING ? 2 : 1
}

/** NPC ids with a strong feeling about any of these characters. */
export function whoFeelsStrongly(characters: Array<{ relationships?: unknown }>): Set<string> {
  return new Set(
    characters.flatMap((c) =>
      Object.entries(regardMap(c.relationships)).filter(([, entry]) => feelsStrongly(entry)).map(([id]) => id)
    )
  )
}

/**
 * One line per person for the storyteller, strongest feeling first. A person
 * missing from `nameById` (dead, or not met yet) is left out.
 */
export function describeFeelings(relationships: unknown, nameById: ReadonlyMap<string, string>): string[] {
  return Object.entries(regardMap(relationships))
    .filter(([id]) => nameById.has(id))
    .sort(([idA, a], [idB, b]) => Math.abs(regard(b)) - Math.abs(regard(a)) || (idA < idB ? -1 : 1))
    .slice(0, MAX_FEELINGS_IN_PROMPT)
    .map(([id, entry]) => {
      const meters = `trust ${num(entry.trust)}, tension ${num(entry.tension)}, respect ${num(entry.respect)}, fear ${num(entry.fear)}`
      const why = entry.why?.map((m) => m.text).join('; ')
      return `${nameById.get(id)}: ${meters}${why ? ` (because: ${why})` : ''}`
    })
}

/**
 * A character as any client may see it. The feelings behind the meters are
 * other people's private opinions, so they never leave the server; players
 * see the diegetic labels in npcRelationship.ts instead.
 */
export function withoutHiddenFeelings<T extends object>(character: T): Omit<T, 'relationships'> {
  const { relationships: _hidden, ...rest } = character as T & { relationships?: unknown }
  return rest as Omit<T, 'relationships'>
}
