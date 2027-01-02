// Which rules a campaign plays by (Campaign.playStyle).
//
// A style changes the odds, the moves on offer, or what violence costs.
// moveFlavor.ts only renames moves; this changes what they do. The styles
// are a fixed, reviewed list: world generation picks one of them, and an
// admin can change it, but nothing can invent one.
//
// No server imports: the create and settings screens list these too.

import { BASIC_MOVES, INTRIGUE_MOVES, type PbtAMove } from '@/lib/pbta-moves'
import type { Engagement } from './zones'

export type PlayStyleKey = 'standard' | 'grim' | 'heroic' | 'intrigue'
export type OutcomeBand = 'strongHit' | 'weakHit' | 'miss'

export interface PlayStyle {
  key: PlayStyleKey
  label: string
  /** Shown to players, so it never states the odds. */
  summary: string
  /** Told to world generation, to choose by. */
  suits: string
  /** Lowest total that succeeds cleanly, and lowest that succeeds at all. */
  strongHitAt: number
  weakHitAt: number
  moves: PbtAMove[]
  /** Violence can succeed, but never cleanly. */
  violenceAlwaysCosts: boolean
  /** Added to a failed violent action's outcome for the narrator. Where it is
   *  set, such a failure also hurts more (harmLimits.ts). */
  failedViolence: string | null
  /** Standing direction for the narrator, or null for none. */
  narration: string | null
}

const STANDARD: PlayStyle = {
  key: 'standard',
  label: 'Balanced',
  summary: 'Success usually comes with a complication. The rules every world started with.',
  suits: 'adventure of any kind, or anything that does not clearly fit another style',
  strongHitAt: 10,
  weakHitAt: 7,
  moves: BASIC_MOVES,
  violenceAlwaysCosts: false,
  failedViolence: null,
  narration: null,
}

export const PLAY_STYLES: Record<PlayStyleKey, PlayStyle> = {
  standard: STANDARD,
  grim: {
    ...STANDARD,
    key: 'grim',
    label: 'Grim',
    summary: 'You can win, but it almost always costs you, and a fight that goes wrong hurts more.',
    suits: 'survival, horror, grimdark, war, or any world where people get by at a price',
    strongHitAt: 11,
    failedViolence:
      'This world is grim and the violence went wrong: if anyone or anything could plausibly hurt them, it does, and seriously.',
    narration:
      'This is a grim world. Costs are lasting ones: things break, people remember, wounds linger. Help is scarce and rarely free.',
  },
  heroic: {
    ...STANDARD,
    key: 'heroic',
    label: 'Heroic',
    summary: 'Your characters are capable, and bold plans tend to work.',
    suits: 'superheroes, pulp, swashbuckling, epic or high fantasy about larger-than-life people',
    strongHitAt: 9,
    weakHitAt: 6,
    narration:
      'This is a heroic world. The characters are competent and it shows. When they fail, the opposition was formidable or their luck turned; they never look foolish.',
  },
  intrigue: {
    ...STANDARD,
    key: 'intrigue',
    label: 'Intrigue',
    summary: 'Favors and secrets are weapons. Violence can work, but it always leaves a mess.',
    suits: 'politics, courts, espionage, noir, crime families, or any world where power is social',
    moves: [...BASIC_MOVES, ...INTRIGUE_MOVES],
    violenceAlwaysCosts: true,
    narration:
      'This is a world of intrigue. Power is who owes whom and who knows what. Violence always leaves something behind: a witness, a grudge, a body to explain.',
  },
}

export const PLAY_STYLE_LIST: PlayStyle[] = Object.values(PLAY_STYLES)

export function isPlayStyleKey(value: unknown): value is PlayStyleKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PLAY_STYLES, value)
}

/** The stored or generated value as a style. Anything unknown is Balanced. */
export function playStyleFor(value: unknown): PlayStyle {
  return isPlayStyleKey(value) ? PLAY_STYLES[value] : STANDARD
}

/** Force used on someone, not a threat made with words. */
export function isViolent(moveKey: string, engagement: Engagement): boolean {
  if (moveKey === 'help_or_interfere') return false
  if (engagement === 'melee' || engagement === 'ranged') return true
  return moveKey === 'go_aggro' && engagement !== 'social'
}

/** Which band a total lands in under this style. */
export function outcomeForStyle(style: PlayStyle, total: number, violent: boolean): OutcomeBand {
  if (total >= style.strongHitAt) return violent && style.violenceAlwaysCosts ? 'weakHit' : 'strongHit'
  return total >= style.weakHitAt ? 'weakHit' : 'miss'
}
