// How one event came about, and what came of it, told to players.
//
// The links are WorldEventCause rows, written when events are saved
// (tick/worldEventLog.ts). This walks them and turns what it finds into the
// chronicle's own sentences.
//
// Two kinds of event have no sentence to show. One that is merely
// bookkeeping is stepped through, so the chain does not end at it. One the
// fog hides ends the chain there, and the caller is told nothing about it:
// "there is more you cannot see" would itself be a leak.

import { prisma } from '@/lib/prisma'
import { visibleTo, type CampaignRole } from '@/lib/api/visibility'
import type { FogGatedEvent } from '@/lib/api/worldEventFog'
import { phraseWorldEvent, type WorldEventKind } from './worldEventPhrasing'

const EVENT_SELECT = {
  id: true, turnNumber: true, type: true, significant: true,
  targetType: true, targetId: true, targetName: true,
  previousValue: true, newValue: true, relatedIds: true,
  // `reason` is deliberately absent: it is GM-grade, as in the chronicle.
} as const

export interface TraceEvent {
  id: string
  turnNumber: number
  type: string
  significant: boolean
  targetType: string
  targetId: string
  targetName: string
  previousValue: string | null
  newValue: string | null
  relatedIds: string[]
}

export interface TraceStep {
  id: string
  turnNumber: number
  text: string
  kind: WorldEventKind
  /** Who or what else it concerned, where that is common knowledge. */
  involving: string[]
}

/** Links followed in one direction, and sentences kept from them. */
const MAX_DEPTH = 10
const MAX_STEPS = 10

/** Events whose sentence keeps somebody anonymous. What led to them would
 *  say who, so nobody gets to follow them back. */
const ANONYMOUS = new Set(['faction.ambitionTargeted', 'faction.testimony'])

/** Which related ids may be named for each type. Anything else stays quiet. */
const NAMEABLE: Record<string, (ids: string[]) => string[]> = {
  'faction.warDeclared': (ids) => ids,
  'faction.warJoined': (ids) => ids,
  'faction.warResolved': (ids) => ids,
  'faction.warEnded': (ids) => ids,
  'faction.warLeft': (ids) => ids,
  'faction.peaceOffered': (ids) => ids,
  'faction.peaceRefused': (ids) => ids,
  'faction.peaceMade': (ids) => ids,
  'faction.pactMade': (ids) => ids,
  'faction.pactOffered': (ids) => ids,
  'faction.pactRefused': (ids) => ids,
  'faction.pactKept': (ids) => ids,
  'faction.pactCalled': (ids) => ids,
  'faction.pactBroken': (ids) => ids,
  'character.favorRepaid': (ids) => ids,
  'character.favorRefused': (ids) => ids,
  'npc.promiseKept': (ids) => ids,
  'npc.promiseBroken': (ids) => ids,
  'faction.armyArrived': (ids) => ids,
  'faction.armyPassed': (ids) => ids,
  'faction.battle': (ids) => ids,
  'faction.relationship': (ids) => ids,
  'faction.aidRefused': (ids) => ids,
  'faction.territoryClaimed': (ids) => ids,
  'faction.territoryContested': (ids) => ids.slice(0, 1),
  'npc.allegiance': (ids) => ids,
  'character.promiseKept': (ids) => ids,
  'character.promiseBroken': (ids) => ids,
  'character.promiseFailed': (ids) => ids,
}

export async function getTraceEvent(campaignId: string, eventId: string): Promise<TraceEvent | null> {
  return prisma.worldEvent.findFirst({ where: { id: eventId, campaignId }, select: EVENT_SELECT })
}

async function linked(ids: string[], direction: 'causes' | 'effects'): Promise<Array<{ from: string; event: TraceEvent }>> {
  if (direction === 'causes') {
    const rows = await prisma.worldEventCause.findMany({
      where: { eventId: { in: ids } }, select: { eventId: true, cause: { select: EVENT_SELECT } },
    })
    return rows.map((row) => ({ from: row.eventId, event: row.cause }))
  }
  const rows = await prisma.worldEventCause.findMany({
    where: { causeId: { in: ids } }, select: { causeId: true, event: { select: EVENT_SELECT } },
    orderBy: { event: { turnNumber: 'asc' } },
    take: 100,
  })
  return rows.map((row) => ({ from: row.causeId, event: row.event }))
}

/** The nearest events in one direction that a player may be told of, oldest first. */
export async function traceEvents(
  start: TraceEvent,
  direction: 'causes' | 'effects',
  isVisible: (event: FogGatedEvent) => boolean
): Promise<TraceEvent[]> {
  const seen = new Set([start.id])
  const told = new Set<string>()
  const steps: Array<{ event: TraceEvent; depth: number }> = []
  let frontier = direction === 'causes' && ANONYMOUS.has(start.type) ? [] : [start.id]

  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0 && steps.length < MAX_STEPS; depth++) {
    const next: string[] = []
    for (const { event } of await linked(frontier, direction)) {
      if (seen.has(event.id)) continue
      seen.add(event.id)
      if (!isVisible(event)) continue
      if (direction === 'effects' && ANONYMOUS.has(event.type)) continue
      const phrased = event.significant ? phraseWorldEvent(event) : null
      // A long decline is one thing to say, however many turns it took.
      if (phrased && !told.has(phrased.text) && steps.length < MAX_STEPS) {
        told.add(phrased.text)
        steps.push({ event, depth })
      }
      if (!ANONYMOUS.has(event.type)) next.push(event.id)
    }
    frontier = next
  }
  // A turn's events are saved together, so within one only the links say
  // which came first.
  const later = direction === 'causes' ? -1 : 1
  return steps
    .sort((a, b) => a.event.turnNumber - b.event.turnNumber || later * (a.depth - b.depth))
    .map((step) => step.event)
}

/** Sentences for a set of events, naming only those this role knows of. */
export async function tellEvents(campaignId: string, role: CampaignRole, events: TraceEvent[]): Promise<TraceStep[]> {
  const nameable = (event: TraceEvent) => NAMEABLE[event.type]?.(event.relatedIds) ?? []
  const ids = [...new Set(events.flatMap(nameable))]
  const names = new Map<string, string>()
  if (ids.length > 0) {
    const where = { campaignId, id: { in: ids } }
    const select = { id: true, name: true }
    const found = await Promise.all([
      prisma.faction.findMany({ where: { ...where, ...visibleTo('faction', role) }, select }),
      prisma.location.findMany({ where: { ...where, ...visibleTo('location', role) }, select }),
      prisma.nPC.findMany({ where: { ...where, ...visibleTo('npc', role) }, select }),
    ])
    for (const { id, name } of found.flat()) names.set(id, name)
  }
  return events.flatMap((event) => {
    const phrased = phraseWorldEvent(event)
    if (!phrased) return []
    return [{
      id: event.id,
      turnNumber: event.turnNumber,
      text: phrased.text,
      kind: phrased.kind,
      involving: nameable(event).map((id) => names.get(id)).filter((name): name is string => !!name),
    }]
  })
}

/** One line of a trace as prose. */
export function stepText(step: Pick<TraceStep, 'text' | 'involving'>): string {
  return step.involving.length > 0 ? `${step.text.replace(/\.$/, '')} (${step.involving.join(', ')}).` : step.text
}
