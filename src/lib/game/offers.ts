// What people ask the party for when the world goes wrong around them.
//
// An offer is a quest nobody has taken up yet. What is wrong, who asks, what
// they can pay and when it stops mattering all come from the world as it is.
// The storyteller brings it to the party, and saying yes happens in a scene.

import { BROKE_THRESHOLD as BROKE } from './factionPayout'
import { band } from './tick/types'

export const NEED_KINDS = ['ROAD', 'RUIN', 'WAR', 'DEATH', 'FLIGHT', 'STORES'] as const
export type NeedKind = (typeof NEED_KINDS)[number]

/** Offers open at once. */
export const MOST_OPEN = 2
/** World turns between one offer and the next. */
export const BETWEEN = 3
/** World turns before an offer nobody answered is off. */
export const PATIENCE = 10
/** With this much already on their hands, nobody asks them for more. */
export const BUSY = 5

export interface Happening {
  id: string
  type: string
  targetId: string
  relatedIds: string[]
  previousValue: string | null
  newValue: string | null
  importance: string
}
export interface PlaceNow { id: string; name: string; conditionScore: number; ownerFactionId: string | null }
export interface PowerNow { id: string; name: string; resources: number; leaderCharacterId: string | null }
export interface PersonNow { id: string; name: string; locationId: string | null; factionId: string | null; factionRole: string | null; importance: number }

/** The world as the party knows it: nobody and nowhere they have not found. */
export interface Known {
  places: ReadonlyMap<string, PlaceNow>
  powers: ReadonlyMap<string, PowerNow>
  /** The living, most important first. */
  people: PersonNow[]
  /** Who the dead left behind, by the id of the dead. */
  mourners: ReadonlyMap<string, { name: string; factionId: string | null; friends: string[] }>
  /** The fight two powers are in, as `attacker:defender`. */
  wars: ReadonlyMap<string, string>
  /** Who would never ask these people for anything. */
  hostile: ReadonlySet<string>
}

export interface Asker { kind: 'npc' | 'faction'; id: string; name: string; factionId: string | null }
export interface Offer {
  kind: NeedKind
  targetId: string
  name: string
  description: string
  objective: string
  asker: Asker
}

/** Pure. Who speaks for a place: somebody who lives there, or whoever holds it. */
function voiceOf(place: PlaceNow, known: Known): Asker | null {
  const local = known.people.find((p) => p.locationId === place.id && p.importance >= 3 && !known.hostile.has(p.id) && !(p.factionId && known.hostile.has(p.factionId)))
  return local ? person(local) : head(place.ownerFactionId, known)
}

const person = (p: PersonNow): Asker => ({ kind: 'npc', id: p.id, name: p.name, factionId: p.factionId })

/** Pure. Who speaks for a power. One the party leads does not ask itself. */
function head(id: string | null, known: Known): Asker | null {
  const power = id ? known.powers.get(id) : undefined
  if (!power || power.leaderCharacterId || known.hostile.has(power.id)) return null
  const leader = known.people.find((p) => p.factionId === power.id && p.factionRole === 'LEADER' && !known.hostile.has(p.id))
  return leader ? person(leader) : { kind: 'faction', id: power.id, name: power.name, factionId: power.id }
}

/** Pure. What somebody would ask for because of this, or null. */
export function offerFrom(e: Happening, known: Known): Offer | null {
  const place = known.places.get(e.targetId)
  const offer = (kind: NeedKind, targetId: string, asker: Asker | null, name: string, description: string, objective: string): Offer | null =>
    asker && { kind, targetId, asker, name, description: description.replace('{asker}', asker.name), objective }

  if (e.type === 'location.supply' && e.newValue === 'CUT') {
    const from = known.places.get(e.relatedIds[0] ?? '')
    if (!place || !from || !e.relatedIds[1]) return null
    return offer('ROAD', e.relatedIds[1], voiceOf(place, known), `The road from ${from.name}`,
      `Goods from ${from.name} have stopped reaching ${place.name}, and people there are going short. {asker} is looking for somebody who can do something about it.`,
      `Get goods through from ${from.name} to ${place.name}, or see the road opened again`)
  }
  if (e.type === 'location_condition.conditionScore') {
    if (!place || Number(e.newValue) >= Number(e.previousValue) || place.conditionScore >= 40) return null
    return offer('RUIN', place.id, voiceOf(place, known), `Help for ${place.name}`,
      `${place.name} is ${place.conditionScore < 25 ? 'in ruins' : 'badly damaged'}, and its people cannot put it right alone. {asker} is asking anybody who will listen.`,
      `Bring ${place.name} what it needs to get back on its feet, or put a stop to what is destroying it`)
  }
  if (e.type === 'location_population.populationFlight') {
    const to = known.places.get(e.relatedIds[0] ?? '')
    if (!place || !to) return null
    return offer('FLIGHT', place.id, voiceOf(place, known) ?? voiceOf(to, known), `The people leaving ${place.name}`,
      `People are leaving ${place.name} for ${to.name} with what they can carry, and not all of them will get there without help. {asker} wants somebody to go with them.`,
      `See the people leaving ${place.name} safely to ${to.name}`)
  }
  if (e.type === 'faction.warDeclared') {
    const [attacker, defender] = [known.powers.get(e.targetId), known.powers.get(e.relatedIds[0] ?? '')]
    const war = attacker && defender && known.wars.get(`${attacker.id}:${defender.id}`)
    // Nobody asks for help against somebody the party leads.
    if (!war || attacker.leaderCharacterId) return null
    return offer('WAR', war, head(defender.id, known), `${defender.name} against ${attacker.name}`,
      `${attacker.name} has gone to war with ${defender.name}. {asker} needs people who can do what an army cannot.`,
      `Do ${attacker.name} real harm in the war, or bring them to make peace`)
  }
  if (e.type === 'npc.isAlive' && e.newValue === 'deceased') {
    const dead = known.mourners.get(e.targetId)
    if (!dead) return null
    const friend = known.people.find((p) => dead.friends.includes(p.id) && !known.hostile.has(p.id))
    return offer('DEATH', e.targetId, friend ? person(friend) : head(dead.factionId, known), `What became of ${dead.name}`,
      `${dead.name} is dead, and all {asker} has is the bare news of it. They want to know how it happened, and what was left.`,
      `Find out how ${dead.name} died, and bring back whatever can be brought back`)
  }
  if (e.type === 'faction.resources' && band(Number(e.newValue)) === 'LOW' && band(Number(e.previousValue)) !== 'LOW') {
    const power = known.powers.get(e.targetId)
    if (!power) return null
    return offer('STORES', power.id, head(power.id, known), `${power.name}'s empty stores`,
      `${power.name} has run through what it had put by, and there are people it can no longer feed or pay. {asker} is asking for help, and would rather it were not talked about.`,
      `Find ${power.name} food, coin or a lender to see it through`)
  }
  return null
}

/** Pure. What the asker can really pay. Gold comes out of their faction's
 *  stores; anybody else can only owe. */
export function rewardFrom(asker: Asker, powers: ReadonlyMap<string, PowerNow>, grave: boolean): { gold: number | null; text: string } {
  const purse = asker.factionId ? powers.get(asker.factionId) : undefined
  if (purse && purse.resources >= BROKE) {
    const gold = Math.round(purse.resources / 10) * (grave ? 50 : 30)
    return { gold, text: `${gold} gold, from ${purse.name}'s stores` }
  }
  return { gold: null, text: `${asker.name} has nothing to pay with, and will owe a favor for it` }
}

/** Pure. What is said when the trouble is over without anybody's help. */
export function overNow(kind: string, name: { place?: string; power?: string }): string {
  switch (kind) {
    case 'ROAD': return 'The road is open again.'
    case 'RUIN': case 'FLIGHT': return `${name.place ?? 'The place'} is back on its feet.`
    case 'WAR': return 'The war is over.'
    default: return `${name.power ?? 'They'} can pay their own way again.`
  }
}

const ABOUT_A_PLACE = new Set<string>(['RUIN', 'FLIGHT'])

/** Pure. Is the party already being asked about this? */
export const clashes = (offer: Offer, open: Array<{ needKind: string | null; needTargetId: string | null }>): boolean =>
  open.some((q) => q.needTargetId === offer.targetId && (q.needKind === offer.kind || (ABOUT_A_PLACE.has(q.needKind ?? '') && ABOUT_A_PLACE.has(offer.kind))))
