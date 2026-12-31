// How somebody speaks (NPC.voice): one line, kept, so they sound like
// themselves every time they open their mouth and like nobody else.
//
// It comes with a generated world, or from the scene they first turn up in.
// Anybody still without one is given it after a scene they were in
// (lib/ai/npcVoices.ts). Campaign admins can rewrite it.

export const MAX_VOICE = 240
const MOST_IN_PROMPT = 12

export const VOICE_BRIEF =
  'how they talk, in one line: rhythm and length of their sentences, the kind of words they reach for, one habit of speech that is theirs alone, and what they never say plainly. ' +
  'Concrete enough that a line of theirs could be picked out with the name covered. No accents spelled out, no catchphrase to repeat'

/** Pure: a voice fit to store, or null. */
export function tidyVoice(voice: unknown): string | null {
  return typeof voice === 'string' ? voice.replace(/\s+/g, ' ').trim().slice(0, MAX_VOICE) || null : null
}

/** Pure: is this person called by name here, in full or by a name of their own? */
export function isNamedIn(name: string, text: string): boolean {
  const said = (words: string) =>
    new RegExp(`(^|[^\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
  if (said(name)) return true
  // "Captain Rusk" is Rusk to everybody. A capital keeps "the Guard" out.
  const last = name.trim().split(/\s+/).pop()!
  return last !== name && last.length > 3 && /^\p{Lu}/u.test(last) && !/^the\b/i.test(name) &&
    new RegExp(`(^|[^\\p{L}\\p{N}])${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(text)
}

/**
 * Pure: the voices the storyteller needs now. Whoever the scene has named
 * comes first, however minor, then whoever is likely to walk in.
 */
export function voicesHere(
  everybody: Array<{ id: string; name: string; voice?: string | null; isAlive: boolean; isDiscovered: boolean }>,
  likely: Array<{ id: string }>,
  text: string
): string[] {
  const near = new Set(likely.map((n) => n.id))
  const speaking = everybody.filter((n) => n.voice && n.isAlive && n.isDiscovered)
  const named = speaking.filter((n) => isNamedIn(n.name, text))
  return [...named, ...speaking.filter((n) => near.has(n.id) && !named.includes(n))]
    .slice(0, MOST_IN_PROMPT)
    .map((n) => `${n.name}: ${n.voice}`)
}
