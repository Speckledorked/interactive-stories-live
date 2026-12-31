// Holding a secret over somebody: what they want for it, whether whoever it
// is about gives in, and what comes of a refusal.
//
// Pure and free of the database. Doing it is ./leverage.ts, and people doing
// it to each other while nobody plays is tick/leverageTick.ts.

import type { FactionLawKind, LeverageStatus, LeverageWant } from '@prisma/client'
import { describePetition } from './laws'

/** Whoever holds the secret. */
export interface Presser {
  ambition: number
  /** The faction they belong to. */
  factionId: string | null
  loyalty: number
  /** What they would have changed at home, if anything. */
  law: { kind: FactionLawKind; repeal: boolean } | null
}

export interface Pressed {
  isPlayer: boolean
  /** A player's purse. */
  gold: number
  leads: { id: string; resources: number; atOddsWith: string[] } | null
  /** They know something else worth having. */
  knowsMore: boolean
}

/** Stores a leader must have before there is anything to squeeze out of them. */
export const WORTH_SQUEEZING = 25
/** A purse too thin to be worth the trouble. */
const WORTH_ASKING = 20
const COIN_PER_WEIGHT = 25

/** Pure: what they would ask for, or null when there is nothing in it for them. */
export function wantOf(holder: Presser, target: Pressed, weight: number): { want: LeverageWant; amount?: number } | null {
  const seat = target.leads
  if (seat && seat.id === holder.factionId) {
    if (holder.loyalty >= 50) return null
    if (holder.ambition >= 70 && weight >= 2) return { want: 'OFFICE' }
    return holder.law ? { want: 'LAW' } : null
  }
  if (seat && holder.factionId && seat.atOddsWith.includes(holder.factionId)) return { want: 'TRUCE' }
  if (target.isPlayer) {
    if (target.gold < WORTH_ASKING) return { want: 'FAVOR' }
    return { want: 'COIN', amount: Math.max(10, Math.min(COIN_PER_WEIGHT * weight, Math.floor(target.gold / 2))) }
  }
  if (seat && seat.resources >= WORTH_SQUEEZING) return { want: 'COIN' }
  return target.knowsMore ? { want: 'SECRET' } : null
}

/** What giving in costs them, against what the secret would. */
const PRICE: Record<LeverageWant, number> = { OFFICE: 45, TRUCE: 20, COIN: 15, SECRET: 15, FAVOR: 15, LAW: 10 }

/** Pure: whether an NPC gives in. Each time they already have makes the next less likely. */
export function givesIn(who: { selfPreservation: number }, weight: number, want: LeverageWant, before: number): boolean {
  return weight * 20 + who.selfPreservation - PRICE[want] - 15 * before >= 50
}

/** Pure: refused, whether they do as they threatened or think better of it. */
export function carriesItOut(holder: { selfPreservation: number; fear: number }, targetLeads: boolean): boolean {
  return holder.fear < 50 && !(targetLeads && holder.selfPreservation >= 70)
}

export interface Terms {
  want: LeverageWant
  amount: number | null
  law: FactionLawKind | null
  repeal: boolean
  terms: string | null
}

/** Pure: what is wanted, as the end of "They want …". */
export function wantWords(l: Terms): string {
  if (l.terms) return l.terms
  switch (l.want) {
    case 'COIN': return l.amount ? `${l.amount} gold` : 'money'
    case 'LAW': return l.law ? describePetition(l.law, l.repeal) : 'the law changed'
    case 'OFFICE': return 'to lead in their place'
    case 'TRUCE': return 'peace between their people'
    case 'SECRET': return 'to be told something else worth knowing'
    case 'FAVOR': return 'a favor, whatever it turns out to be'
  }
}

/** Pure: where it stands, for the storyteller. */
export function describeHold(l: Terms & { status: LeverageStatus }, holder: string, target: string): string {
  const stands: Partial<Record<LeverageStatus, string>> = {
    PRESSED: 'No answer yet.',
    DEFIED: `${target} refused, and ${holder} has yet to act on it.`,
    GAVE_IN: `${target} gave in, and ${holder} has kept quiet for it.`,
    BACKED_DOWN: `${target} refused, and ${holder} thought better of it.`,
  }
  return `${holder} is holding this over ${target} and wants ${wantWords(l)}. ${stands[l.status] ?? ''}`.trim()
}
