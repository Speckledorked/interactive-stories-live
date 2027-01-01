// src/lib/game/tick/causes.ts
//
// What led to an event, as links between WorldEvent rows.
//
// A tick handler cannot name the row that caused a change: this turn's rows
// are not written until every handler has run. So a cause is described
// ("the last time these two became rivals") and looked up when the batch is
// saved, first in the batch itself and then in history.
//
// EVENT_CAUSES says what each kind of event follows from. A rule may only
// name something the simulation actually required or reacted to, never
// something that merely happened nearby. An event that starts a chain is
// listed in ROOT_EVENTS with why. causes.test.ts fails when a significant
// event a tick handler writes is in neither.

import type { WorldChange } from './types'

export interface CauseRef {
  /** `${targetType}.${field}`, as stored on WorldEvent.type. */
  type?: string | string[]
  /** The event happened to one of these. */
  target?: string[]
  /** The event concerned every one of these, as target or related. */
  involves?: string[]
  newValue?: string[]
  direction?: 'up' | 'down'
  /** Ignore anything older than this many turns. */
  within?: number
  /** The very event, when the handler was reacting to one it had read. */
  eventId?: string
}

/** The columns a cause is matched on. */
export interface CausalEvent {
  type: string
  targetId: string
  relatedIds: string[]
  previousValue: string | null
  newValue: string | null
  turnNumber: number
}

const RECENT = 15
const WAR = ['faction.warDeclared', 'faction.warJoined']

type CauseRule = (change: WorldChange, related: string[]) => CauseRef[]

export const fell = (type: string, target: string[], within = RECENT): CauseRef => ({ type, target, direction: 'down', within })
/** The war these are caught up in: the latest one to name them all. */
export const warOver = (...ids: string[]): CauseRef => ({ type: WAR, involves: ids })
/** The struggle over a place, wherever it stands now. */
export const contestOver = (locationId: string): CauseRef => ({ type: 'faction.territoryContested', involves: [locationId] })

const committed = (target: string[]): CauseRef => ({ type: ['faction.ambitionCommitted', 'faction.agendaContinued'], target })
const died = (target: string[]): CauseRef => ({ type: 'npc.isAlive', target, newValue: ['deceased'] })
const collapsed = (target: string[]): CauseRef => ({ type: 'faction.collapsed', target })
const pursuing = (id: string): CauseRef => ({ type: 'faction.goal', target: [id] })

/** A standing that drifts with what a faction is doing, and with whatever
 *  already knocked it down on the way to this. */
const drift = (type: string): CauseRule => (c) => [
  pursuing(c.entityId),
  ...(Number(c.newValue) < Number(c.previousValue) ? [fell(type, [c.entityId], 3)] : []),
]

export const EVENT_CAUSES: Record<string, CauseRule> = {
  // related: the defender, then the contested place when there is a prize.
  'faction.warDeclared': (c, [defender, prize]) => [
    ...(prize ? [contestOver(prize)] : []),
    { type: 'faction.goal', target: [c.entityId], newValue: ['EXPAND', 'DESTABILIZE_RIVAL'] },
    { type: 'faction.relationship', involves: [c.entityId, defender], newValue: ['RIVAL'] },
  ],
  // related: the ally they came in for, then who it is at war with.
  'faction.warJoined': (c, related) => [
    { type: 'faction.warDeclared', involves: related },
    { type: 'faction.relationship', involves: [c.entityId, related[0]], newValue: ['ALLY'] },
  ],
  // related: the other side, then the contested place.
  'faction.warResolved': (c, [other]) => [
    { type: 'faction.battle', involves: [c.entityId, other], within: RECENT },
    { type: 'faction.warDeclared', involves: [c.entityId, other] },
    { type: 'faction.warJoined', involves: [c.entityId, other], within: RECENT },
  ],
  // related: who it was put to, or who had asked.
  'faction.peaceOffered': (c, [other]) => [
    { type: 'faction.battle', involves: [c.entityId, other], within: RECENT },
    { type: 'faction.warDeclared', involves: [c.entityId, other] },
  ],
  'faction.peaceRefused': (c, [other]) => [{ type: 'faction.warDeclared', involves: [c.entityId, other] }],
  // related: the other side, then the place it was over.
  'faction.peaceMade': (c, [other]) => [{ type: 'faction.warDeclared', involves: [c.entityId, other] }],
  // related: who it was sworn to, offered to, called on or broken with.
  'faction.pactMade': (c, [other]) => [{ type: 'faction.relationship', involves: [c.entityId, other] }],
  'faction.pactOffered': (c, [other]) => [{ type: 'faction.relationship', involves: [c.entityId, other] }],
  'faction.pactRefused': (c, [other]) => [{ type: 'faction.pactOffered', involves: [c.entityId, other], within: 60 }],
  'faction.pactKept': (c, [other]) => [{ type: 'faction.pactMade', involves: [c.entityId, other] }],
  'faction.pactCalled': (c, [other]) => [{ type: 'faction.pactMade', involves: [c.entityId, other] }],
  'faction.pactBroken': (c, [other]) => [{ type: 'faction.pactMade', involves: [c.entityId, other] }],
  // related: whoever they were helping, then the enemy.
  'faction.warLeft': (c) => [{ type: 'faction.warJoined', target: [c.entityId] }],
  // related: who they are up against, then where.
  'faction.armyArrived': (c, [other]) => [
    { type: 'faction.warJoined', target: [c.entityId], within: RECENT },
    { type: 'faction.warDeclared', involves: [c.entityId, other] },
  ],
  // related: who they are at war with, then where they came through.
  'faction.armyPassed': (c, [other]) => [
    { type: 'faction.warJoined', target: [c.entityId], within: RECENT },
    { type: 'faction.warDeclared', involves: [c.entityId, other] },
  ],
  // related: who lost it, then where, or the two ends of the road.
  'faction.battle': (c, [loser]) => [
    { type: WAR, involves: [c.entityId, loser] },
    { type: 'faction.armyArrived', target: [c.entityId, loser], within: RECENT },
  ],
  'faction.warEnded': (c, [other]) => [
    { ...collapsed([other]), within: 3 },
    { type: 'faction.warDeclared', involves: [c.entityId, other] },
  ],

  'faction.collapsed': (c) => [fell('faction.stability', [c.entityId])],
  'faction.stability': (c, related) => {
    // related: who died, who fell, or who could not pay.
    if (c.wakeSourceType === 'NPC') return [died(related)]
    if (c.wakeSourceType === 'FACTION') return [{ ...collapsed(related), within: 3 }]
    if (c.wakeSourceType === 'FACTION_DEFAULT') return [{ ...collapsed(related), within: 3 }, fell('faction.resources', related)]
    if (c.origin === 'wake') return []
    // related: the emptying places, when people leaving is what shook it.
    return related.length > 0
      ? [{ type: 'location_population.populationFlight', target: related, within: 2 }]
      : drift('faction.stability')(c, related)
  },
  // related: whoever lent it.
  'faction.resources': (c, related) => related.length > 0
    ? [
        fell('faction.resources', [c.entityId]),
        { type: 'faction.relationship', involves: [c.entityId, ...related], newValue: ['ALLY'] },
      ]
    : drift('faction.resources')(c, related),
  'faction.military': drift('faction.military'),
  // related: whoever is on the other end of it. The debt began with a loan.
  // related: whose border law it was.
  'faction.borderTrade': (c, [neighbor]) => [{ type: 'faction.lawEnacted', target: [neighbor], newValue: [c.newValue === 'FLOWING' ? 'OPEN_BORDERS' : 'CLOSED_BORDERS'] }],
  'faction.aidRefused': (_c, [broke]) => [fell('faction.resources', [broke])],
  'faction.debt': (c, related) => [{ type: 'faction.resources', involves: [c.entityId, ...related], direction: 'up' }],
  // related: whoever they failed to pay.
  'faction.influence': (c, related) => [
    fell('faction.resources', [c.entityId]),
    ...related.map((id): CauseRef => ({ type: 'faction.resources', involves: [c.entityId, id], direction: 'up' })),
  ],
  'faction.beliefVector': (c) => [
    {
      type: ['faction.warResolved', 'faction.warEnded', ...WAR, 'faction.ambitionResolved', 'faction.stability'],
      target: [c.entityId],
      within: RECENT,
    },
  ],

  'faction.ambitionCommitted': (c) => [pursuing(c.entityId)],
  // related: the thread that ran its course.
  'faction.ambitionResolved': (c, related) => [
    { type: 'clock.currentTicks', target: related },
    committed([c.entityId]),
  ],
  'faction.agendaContinued': (c) => [{ type: 'faction.ambitionResolved', target: [c.entityId], within: 0 }],
  // related: whoever is behind it.
  'faction.ambitionTargeted': (_c, related) => [{ type: 'faction.ambitionResolved', target: related, within: 0 }],
  // related: the place, then whoever is behind it, or whoever lost it.
  'faction.territoryContested': (_c, [place, rival]) => [
    contestOver(place),
    { type: 'faction.ambitionResolved', target: [rival], within: 0 },
  ],
  'faction.territoryClaimed': (c, [place]) => [
    contestOver(place),
    { type: 'faction.ambitionResolved', target: [c.entityId], within: 0 },
  ],
  'faction.crisis': (c) => [{ type: 'faction.ambitionResolved', target: [c.entityId], newValue: ['succeeded'] }],

  // related: who spoke.
  'faction.testimony': (_c, related) => [
    { type: ['character.promiseBroken', 'character.promiseFailed', 'character.promiseKept'], involves: related, within: RECENT },
    { type: ['npc.importance', 'npc.harm', 'npc.allegiance'], target: related },
  ],
  // related: who they left, when they left somebody.
  'npc.allegiance': (_c, [, former]) => former
    ? [fell('faction.stability', [former]), fell('faction.resources', [former])]
    : [],
  // related: the faction they have come to lead, then the leaders it lost.
  'npc.factionRole': (_c, [, ...lost]) => [died(lost)],
  // A death in the world always names its event. This is for the rest.
  'npc.isAlive': (c) => [{ type: ['faction.battle', 'faction.challengeSettled', 'faction.collapsed'], involves: [c.entityId], within: 1 }],
  'npc.jointScheme': (c, related) => [
    { type: 'npc.relationship', involves: [c.entityId, ...related], newValue: ['ALLY'] },
  ],

  // related: where the goods come from, then the road itself.
  'location.supply': (c, [from]) => [
    { type: 'faction.battle', involves: [from], within: RECENT },
    { type: ['faction.armyArrived', 'faction.peaceMade', 'faction.warResolved', 'faction.warEnded', 'faction.warDeclared'], involves: [from], within: RECENT },
    { type: 'faction.battle', involves: [c.entityId], within: RECENT },
    { type: ['faction.armyArrived', 'faction.peaceMade', 'faction.warResolved', 'faction.warEnded', 'faction.warDeclared'], involves: [c.entityId], within: RECENT },
  ],
  'location_population.populationFlight': (c) => [fell('location_condition.conditionScore', [c.entityId])],
  'location_population.homecoming': (c) => [
    { type: 'location_condition.conditionScore', target: [c.entityId], direction: 'up' },
    { type: 'location_population.populationFlight', target: [c.entityId] },
  ],

  // related: the factions or the people behind the thread.
  'clock.currentTicks': (c, related) => [
    { type: 'clock.spawned', target: [c.entityId] },
    committed(related),
    { type: 'npc.jointScheme', target: related },
  ],
  // related: the thread that ran its course.
  'clock.spawned': (_c, related) => [{ type: 'clock.currentTicks', target: related }],
  'faction.clockResolutionEffect': (_c, related) => [{ type: 'clock.currentTicks', target: related }],
  'location_condition.conditionScore': (_c, related) => [{ type: 'clock.currentTicks', target: related }],
  // related: whoever it was made to. The new value of the making is the
  // promise itself, which is the old value of the keeping or breaking.
  'character.promiseKept': (c) => [{ type: 'character.promiseMade', target: [c.entityId], newValue: [String(c.previousValue)] }],
  'character.promiseBroken': (c) => [{ type: 'character.promiseMade', target: [c.entityId], newValue: [String(c.previousValue)] }],
  'character.promiseFailed': (c) => [{ type: 'character.promiseMade', target: [c.entityId], newValue: [String(c.previousValue)] }],
  // related: who it was made to.
  // related: whoever was owed. The old value is what they asked for.
  'character.favorRepaid': (c, [owed]) => [{ type: ['npc.favorCalled', 'faction.favorCalled'], target: [owed], newValue: [String(c.previousValue)] }],
  'character.favorRefused': (c, [owed]) => [{ type: ['npc.favorCalled', 'faction.favorCalled'], target: [owed], newValue: [String(c.previousValue)] }],
  'npc.promiseKept': (c) => [{ type: 'npc.promiseMade', target: [c.entityId], newValue: [String(c.previousValue)] }],
  'npc.promiseBroken': (c) => [{ type: 'npc.promiseMade', target: [c.entityId], newValue: [String(c.previousValue)] }],
  // related: whoever used to be offering it.
  // An offer always names its event.
  'quest.offered': () => [],
  'quest.giver': (_c, related) => [died(related), collapsed(related)],
}

/** Events nothing in the simulation leads up to. */
export const ROOT_EVENTS: Record<string, string> = {
  'location_weather.weather': 'Weather answers to nobody.',
  'npc.currentPlan': 'A step in somebody\'s own routine.',
  'npc.goalCompleted': 'Their own work, finished.',
  'faction.rumor': 'Somebody chose to say it. Who, and why, is theirs to hide.',
  'character.slander': 'Somebody chose to say it. Who, and why, is theirs to hide.',
}

/** Decided in a scene, but the end of something an earlier one began. */
const REACHES_BACK = new Set(['promiseKept', 'promiseBroken', 'promiseFailed', 'favorRepaid', 'favorRefused'])

export function causesOf(change: WorldChange): CauseRef[] {
  // What a scene or a repair did was decided there, not by earlier events.
  const decidedThere = change.origin === 'sceneResolution' || change.origin === 'consequence' || change.origin === 'integrity'
  const refs = change.causes ?? (decidedThere && !REACHES_BACK.has(change.field)
    ? []
    : EVENT_CAUSES[`${change.entityType.toLowerCase()}.${change.field}`]?.(change, change.relatedIds ?? []) ?? [])
  // A ref that names nobody would match everybody.
  return refs.filter((ref) =>
    ref.eventId || [ref.target, ref.involves].some((ids) => ids && ids.length > 0 && ids.every(Boolean))
  )
}

export function matchesCause(ref: CauseRef, event: CausalEvent, turn: number): boolean {
  if (!ref.type || ![ref.type].flat().includes(event.type)) return false
  if (event.turnNumber > turn || (ref.within !== undefined && event.turnNumber < turn - ref.within)) return false
  if (ref.target && !ref.target.includes(event.targetId)) return false
  if (ref.involves?.some((id) => id !== event.targetId && !event.relatedIds.includes(id))) return false
  if (ref.newValue && !ref.newValue.includes(event.newValue ?? '')) return false
  if (ref.direction) {
    const moved = Number(event.newValue) - Number(event.previousValue)
    if (!(ref.direction === 'up' ? moved > 0 : moved < 0)) return false
  }
  return true
}
