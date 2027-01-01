// What is hard to come by in a place, and what that does to prices.
//
// Worked out from what is really so: the trade that should reach it, the
// state it is in, whether it is being fought over, and how its rulers' stores
// stand. Nothing here is stored. It is read off the world each time it is
// asked for, so it ends when its causes do.

import { RESOURCE_SLOT_KINDS, type ResourceSlotKind } from './resourceSlots'

export const GOODS: Record<ResourceSlotKind, string> = {
  grain: 'food', ore: 'metal and tools', timber: 'wood and fuel', trade: 'goods from elsewhere', lore: 'books and learning',
}

export interface Ground {
  id: string
  conditionScore: number
  isContested: boolean
  resourceSlots: string[]
}

/** One road trade comes in by, from the side of the place it should reach. */
export interface Inflow {
  /** Null when the party has never heard of where it comes from. */
  from: { name: string; resourceSlots: string[] } | null
  shut: 'STOPPED' | 'WEATHER' | null
}

export interface Supply {
  /** 0 as ever, 1 dear, 2 twice the price, 3 hardly to be had. */
  strain: 0 | 1 | 2 | 3
  /** What is short, in words. */
  short: string[]
  /** Why, a clause each. */
  because: string[]
  /** A thriving place with its roads open. */
  plenty: boolean
}

const inOrder = (kinds: Iterable<string>) => {
  const wanted = new Set(kinds)
  return RESOURCE_SLOT_KINDS.filter((k) => wanted.has(k)).map((k) => GOODS[k])
}

export function list(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** Pure. `lowStores` names whoever holds the place, when their stores have run down. */
export function supplyOf(place: Ground, inflows: Inflow[], lowStores: string | null): Supply {
  const shut = inflows.filter((i) => i.shut)
  const cutOff = shut.length > 0 && shut.length === inflows.length
  const hurt = place.conditionScore < 25 ? 2 : place.conditionScore < 50 ? 1 : 0
  const score = (cutOff ? 2 : shut.length > 0 ? 1 : 0) + hurt + (place.isContested ? 1 : 0) + (lowStores ? 1 : 0)
  const strain = Math.min(3, score) as Supply['strain']

  const short = new Set<string>()
  // What it makes itself it is only short of when it can no longer make it.
  const makes = new Set(hurt > 0 || place.isContested ? [] : place.resourceSlots)
  for (const { from } of shut) for (const kind of from?.resourceSlots ?? ['trade']) if (!makes.has(kind)) short.add(kind)
  if (cutOff) short.add('trade')
  if (hurt > 0 || place.isContested) for (const kind of place.resourceSlots) short.add(kind)
  if (strain > 0 && short.size === 0) short.add(lowStores ? 'grain' : 'trade')

  const named = (how: 'STOPPED' | 'WEATHER') => list(shut.flatMap((i) => (i.shut === how && i.from ? [i.from.name] : [])))
  const [stopped, stormed] = [named('STOPPED'), named('WEATHER')]
  return {
    strain,
    short: strain === 0 ? [] : inOrder(short),
    because: [
      stopped ? `nothing is getting through from ${stopped}` : shut.some((i) => i.shut === 'STOPPED') ? 'trade is being stopped on the road' : null,
      stormed ? `the weather has closed the road from ${stormed}` : shut.some((i) => i.shut === 'WEATHER') ? 'the weather has closed one of its roads' : null,
      hurt === 2 ? 'it lies in ruins' : hurt === 1 ? 'it is badly damaged' : null,
      place.isContested ? 'it is being fought over' : null,
      lowStores ? `the stores of ${lowStores} have run down` : null,
    ].filter((w): w is string => !!w),
    plenty: strain === 0 && place.conditionScore >= 75 && (inflows.length > 0 || place.resourceSlots.includes('trade')),
  }
}

/** Pure. What a seller asks, for the storyteller. Null when prices are the usual ones. */
export function describePrices(s: Supply): string | null {
  if (s.plenty) return 'well supplied, so everyday things cost a little under the usual and there is a choice of them'
  if (s.strain === 0) return null
  const goods = list(s.short)
  const why = ` (${list(s.because)})`
  if (s.strain === 1) return `short of ${goods}${why}: these cost about half as much again as usual, everything else the usual`
  if (s.strain === 2) return `very short of ${goods}${why}: these cost about twice the usual and there is little choice, everything else somewhat over the usual`
  return `all but out of ${goods}${why}: ordinary sellers have none, what is left costs three or four times the usual or is traded for something better than coin, and everything else is dear`
}

/** Pure. The same, for a player reading about the place. */
export function tellShortage(s: Supply): string | null {
  if (s.plenty) return 'Well supplied. Prices are fair.'
  if (s.strain === 0) return null
  const why = list(s.because)
  return `${s.strain === 3 ? 'All but out' : s.strain === 2 ? 'Very short' : 'Short'} of ${list(s.short)}. ${why.charAt(0).toUpperCase()}${why.slice(1)}.`
}
