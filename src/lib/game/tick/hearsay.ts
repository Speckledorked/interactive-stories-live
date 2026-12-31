// src/lib/game/tick/hearsay.ts
//
// What a faction's leader BELIEVES about a rival, as opposed to what is so.
//
// informationTick has always spread word of events, late and sometimes
// wrong, and people already fled towns over it. Factions did not listen:
// warTick read a rival's true stability straight off its row, so no leader
// could ever be misled. This is the missing step. It turns the news that
// has reached one leader into one belief about one rival, and warTick acts
// on the belief.
//
// Two kinds of news count:
//
//   faction.stability: a real shock (a death, a default, an ally's fall),
//     as it was when the news set out, bent by any distortion on the way.
//   faction.rumor: something a player character put about on purpose. It
//     need not be true, and nothing here checks.
//
// Pure, no DB access.

import type { EventWitnessDistortion } from '@prisma/client'

/** How long news keeps shaping what a leader believes. */
export const HEARSAY_BELIEF_TURNS = 6

/** The same bend migrationTick gives a rumor about a place. */
const DISTORTION_SHIFT = 20

/** Where an outright claim lands on the 0-100 stability scale: clearly
 *  crumbling, or clearly sound. */
const CLAIMED_STABILITY: Record<string, number> = { WEAK: 10, STRONG: 90 }

export const HEARSAY_EVENT_TYPES = ['faction.stability', 'faction.rumor']

export interface HeardNews {
  /** The event it was news of. */
  eventId?: string
  /** When it reached this leader. */
  turnNumber: number
  distorted: boolean
  distortionFlavor: EventWitnessDistortion | null
  aboutFactionId: string
  type: string
  newValue: string | null
}

/**
 * How stable this leader thinks `rivalId` is, or undefined when nothing
 * they have heard says anything about it. The latest news wins.
 */
export function believedStability(news: HeardNews[], ownFactionId: string, rivalId: string): number | undefined {
  let latest: { turnNumber: number; value: number } | undefined

  for (const item of news) {
    // News pinned on the wrong party is heard as being about the rival this
    // leader already watches, and never as the truth about its real subject.
    const misattributed = item.distorted && item.distortionFlavor === 'ATTRIBUTED_WRONG'
    const isAboutRival = misattributed
      ? item.aboutFactionId !== rivalId && item.aboutFactionId !== ownFactionId
      : item.aboutFactionId === rivalId
    if (!isAboutRival) continue

    let value: number
    if (item.type === 'faction.rumor') {
      const claimed = CLAIMED_STABILITY[item.newValue ?? '']
      if (claimed === undefined) continue
      value = claimed
    } else {
      value = item.newValue === null || item.newValue.trim() === '' ? NaN : Number(item.newValue)
      if (!Number.isFinite(value)) continue
      if (item.distorted && item.distortionFlavor === 'EXAGGERATED') value -= DISTORTION_SHIFT
      if (item.distorted && item.distortionFlavor === 'MINIMIZED') value += DISTORTION_SHIFT
      value = Math.max(0, Math.min(100, value))
    }

    // On a tie the worse news wins, so the answer never depends on row order.
    if (!latest || item.turnNumber > latest.turnNumber || (item.turnNumber === latest.turnNumber && value < latest.value)) {
      latest = { turnNumber: item.turnNumber, value }
    }
  }

  return latest?.value
}
