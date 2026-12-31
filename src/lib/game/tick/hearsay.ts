// src/lib/game/tick/hearsay.ts
//
// What a faction's leader BELIEVES about a rival, as opposed to what is so.
//
// informationTick has always spread word of events, late and sometimes
// wrong, and people already fled towns over it. This turns the news that has
// reached one leader into one belief about another faction, and everything one
// faction decides about another goes by it: whether to fight it, befriend it,
// scheme against it or lend to it.
//
// Two kinds of news count:
//
//   faction.stability: a real shock (a death, a default, an ally's fall),
//     as it was when the news set out, bent by any distortion on the way.
//   faction.rumor: something a player character put about on purpose. It
//     need not be true, and nothing here checks.
//
// The judging is pure; whatLeadersBelieve at the end does the reading.

import type { EventWitnessDistortion } from '@prisma/client'
import type { CauseRef } from './causes'
import { band, type TickContext } from './types'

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

export interface Belief {
  /** 0-100, as the leader imagines it. */
  stability: number
  /** The news they have it from. */
  eventId?: string
}

/**
 * How stable this leader thinks `rivalId` is, or undefined when nothing
 * they have heard says anything about it. The latest news wins.
 */
export function beliefAbout(news: HeardNews[], ownFactionId: string, rivalId: string): Belief | undefined {
  let latest: { turnNumber: number; value: number; eventId?: string } | undefined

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
      latest = { turnNumber: item.turnNumber, value, eventId: item.eventId }
    }
  }

  return latest && { stability: latest.value, eventId: latest.eventId }
}

/** Heard to be falling apart. */
export const seemsFailing = (belief: Belief | undefined) => belief !== undefined && band(belief.stability) === 'LOW'
/** Heard to be in the best of health. */
export const seemsSound = (belief: Belief | undefined) => belief !== undefined && band(belief.stability) === 'HIGH'
/** The news behind a decision, for its causes. */
export const heard = (...beliefs: Array<Belief | undefined>): CauseRef[] => beliefs.flatMap((b) => (b?.eventId ? [{ eventId: b.eventId }] : []))

/** What one faction's leader has been told of another. Undefined when they have
 *  heard nothing, or when a player or nobody leads it. */
export type Beliefs = (factionId: string, aboutId: string) => Belief | undefined

/** `leaders` in the order that settles who speaks for a faction with several. */
export async function whatLeadersBelieve(
  ctx: Pick<TickContext, 'db' | 'campaignId' | 'turnNumber'>,
  leaders: Array<{ id: string; factionId: string | null }>
): Promise<Beliefs> {
  const leaderOf = new Map<string, string>()
  for (const { id, factionId } of leaders) if (factionId && !leaderOf.has(factionId)) leaderOf.set(factionId, id)
  const ids = [...leaderOf.values()]
  if (ids.length === 0) return () => undefined
  const rows = await ctx.db.eventWitness.findMany({
    where: {
      campaignId: ctx.campaignId, grade: 'TOLD', npcId: { in: ids }, turnNumber: { gte: ctx.turnNumber - HEARSAY_BELIEF_TURNS },
      worldEvent: { type: { in: HEARSAY_EVENT_TYPES } },
    },
    select: {
      npcId: true, turnNumber: true, distorted: true, distortionFlavor: true,
      worldEvent: { select: { id: true, type: true, targetId: true, newValue: true } },
    },
  })
  // Nobody acts on a lie they have seen through (lieTick.ts).
  const rumorIds = rows.filter((r) => r.worldEvent.type === 'faction.rumor').map((r) => r.worldEvent.id)
  const seenThrough = rumorIds.length > 0
    ? await ctx.db.lieHearer.findMany({
        where: { npcId: { in: ids }, seenThrough: true, lie: { eventId: { in: rumorIds } } },
        select: { npcId: true, lie: { select: { eventId: true } } },
      })
    : []
  const newsByLeader = new Map<string, HeardNews[]>()
  for (const { npcId, worldEvent, ...told } of rows) {
    if (!npcId || seenThrough.some((s) => s.npcId === npcId && s.lie.eventId === worldEvent.id)) continue
    newsByLeader.set(npcId, [...(newsByLeader.get(npcId) ?? []), {
      ...told, eventId: worldEvent.id, type: worldEvent.type, newValue: worldEvent.newValue, aboutFactionId: worldEvent.targetId,
    }])
  }
  return (factionId, aboutId) => {
    const news = newsByLeader.get(leaderOf.get(factionId) ?? '')
    return news && beliefAbout(news, factionId, aboutId)
  }
}
