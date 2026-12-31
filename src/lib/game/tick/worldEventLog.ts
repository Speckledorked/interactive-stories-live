// src/lib/game/tick/worldEventLog.ts
// World Sim — persist every tick/consequence change as a WorldEvent row.
//
// This is the durable event stream. Unlike logSignificantChanges (which only
// writes .significant changes into CampaignMemory, because each of those
// writes costs an embedding call) and syncWikiEntriesForChanges (same gate,
// different consumer), this writes EVERY change — routine numeric nudges
// included — because a plain DB insert is cheap and a complete history is
// the entire point of an event log. Future systems (rumors, economy,
// analytics, recaps) should read from this table instead of coupling
// directly to the tick/consequence code that produced the events.

import { prisma } from '@/lib/prisma'
import type { WorldEventActorType, WorldEventTargetType } from '@prisma/client'
import { WorldChange } from './types'
import { causesOf, matchesCause, type CausalEvent } from './causes'
import type { SimTurn } from '@/lib/game/turnClock'

function actorTypeFor(change: WorldChange): WorldEventActorType {
  // 'sceneResolution' (#175) is the main per-exchange AI GM path — every
  // bit as player-caused as 'consequence', just a different pipeline.
  return change.origin === 'consequence' || change.origin === 'sceneResolution' ? 'PLAYER' : 'SYSTEM'
}

function typeFor(change: WorldChange): string {
  return `${change.entityType.toLowerCase()}.${change.field}`
}

/**
 * #377: the replay identity for one change.
 *
 * A world turn spans ~14 commit boundaries, so a failure partway through
 * re-runs the WHOLE turn at the same turn number. Before this, that retry
 * wrote ~40 duplicate rows — and the duplicates are not inert, because
 * beliefTick/npcDispositionTick derive drift by COUNTING prior-turn rows.
 * A retry silently doubled the drift it fed back into the simulation.
 *
 * The key has to be stable across a replay and distinct between two
 * genuinely different writes. Turn + entity + field + before→after covers
 * the first; the ordinal covers the second, because two handlers really can
 * touch the same field in one turn (seasonTick and economyTick both nudge
 * faction.resources) and those must not collapse into one row. The tick is
 * deterministic, so a replay produces the same change list in the same
 * order and therefore the same ordinals.
 */
export function worldEventDedupeKeys(turnNumber: SimTurn, changes: WorldChange[]): string[] {
  const seen = new Map<string, number>()
  return changes.map((change) => {
    const identity = [
      turnNumber,
      typeFor(change),
      change.entityId,
      change.field,
      String(change.previousValue),
      String(change.newValue),
    ].join('|')
    const ordinal = seen.get(identity) ?? 0
    seen.set(identity, ordinal + 1)
    return `${identity}#${ordinal}`
  })
}

/** The subset of a persisted WorldEvent row callers actually need back —
 * #101's WITNESSED write path needs the real ids (createMany alone never
 * returns rows) to attach EventWitness records to the events a scene's
 * changes just produced, and only cares about the ones that were
 * significant (the same gate CampaignMemory/WikiEntry already use). */
export interface PersistedWorldEvent {
  id: string
  significant: boolean
}

/** Events of one type read back when looking for a cause. Newest first, so
 *  only something with hundreds of later namesakes can be missed. */
const CAUSE_LOOKBACK_ROWS = 200

/**
 * Link each event of a batch to what led to it: the latest match for each
 * cause it names, earlier in this batch or else already on record. Failing
 * costs the links, never the events.
 */
async function linkCauses(
  campaignId: string,
  turnNumber: SimTurn,
  changes: WorldChange[],
  dedupeKeys: string[],
  rows: Array<{ id: string; dedupeKey: string | null }>
): Promise<void> {
  try {
    const idByKey = new Map(rows.map((row) => [row.dedupeKey, row.id]))
    const links: Array<{ eventId: string; causeId: string }> = []
    const batch: CausalEvent[] = changes.map((change) => ({
      type: typeFor(change),
      targetId: change.entityId,
      relatedIds: change.relatedIds ?? [],
      previousValue: String(change.previousValue),
      newValue: String(change.newValue),
      turnNumber,
    }))

    const unresolved: Array<{ eventId: string; ref: ReturnType<typeof causesOf>[number] }> = []
    changes.forEach((change, index) => {
      const eventId = idByKey.get(dedupeKeys[index])
      if (!eventId) return
      for (const ref of causesOf(change)) {
        if (ref.eventId) {
          links.push({ eventId, causeId: ref.eventId })
          continue
        }
        let at = index - 1
        while (at >= 0 && !matchesCause(ref, batch[at], turnNumber)) at--
        const causeId = at >= 0 ? idByKey.get(dedupeKeys[at]) : undefined
        if (causeId) links.push({ eventId, causeId })
        else unresolved.push({ eventId, ref })
      }
    })

    if (unresolved.length > 0) {
      const idsByType = new Map<string, Set<string>>()
      for (const { ref } of unresolved) {
        for (const type of [ref.type!].flat()) {
          const ids = idsByType.get(type) ?? new Set<string>()
          for (const id of [...(ref.target ?? []), ...(ref.involves ?? [])]) ids.add(id)
          idsByType.set(type, ids)
        }
      }
      const batchIds = rows.map((row) => row.id)
      const past = (
        await Promise.all(
          [...idsByType].map(([type, ids]) =>
            prisma.worldEvent.findMany({
              where: {
                campaignId,
                type,
                turnNumber: { lte: turnNumber },
                id: { notIn: batchIds },
                OR: [{ targetId: { in: [...ids] } }, { relatedIds: { hasSome: [...ids] } }],
              },
              select: {
                id: true, type: true, targetId: true, relatedIds: true,
                previousValue: true, newValue: true, turnNumber: true, createdAt: true,
              },
              orderBy: [{ turnNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
              take: CAUSE_LOOKBACK_ROWS,
            })
          )
        )
      )
        .flat()
        .sort((a, b) => b.turnNumber - a.turnNumber || b.createdAt.getTime() - a.createdAt.getTime())
      for (const { eventId, ref } of unresolved) {
        const cause = past.find((event) => matchesCause(ref, event, turnNumber))
        if (cause) links.push({ eventId, causeId: cause.id })
      }
    }

    if (links.length > 0) await prisma.worldEventCause.createMany({ data: links, skipDuplicates: true })
  } catch (error) {
    console.error('⚠️ Failed to link world events to their causes (non-critical):', error)
  }
}

/**
 * Persist a batch of WorldChanges as WorldEvent rows. Best-effort — a
 * failure here shouldn't take down tick processing or scene resolution.
 * Called sequentially before the memory/wiki writes (worldTick.ts), each
 * of which is independently caught at its own call site (#236) so a
 * failure in any one of the three doesn't prevent the others from running.
 */
export async function persistWorldEvents(
  campaignId: string,
  // #437: the SIMULATION turn. This is the funnel every sim-clock history
  // write goes through, so branding it here is what makes a scene counter
  // reaching one of these columns a compile error rather than a silently
  // wrong row. See turnClock.ts.
  turnNumber: SimTurn,
  changes: WorldChange[]
): Promise<{ count: number; events: PersistedWorldEvent[] }> {
  if (changes.length === 0) return { count: 0, events: [] }

  const dedupeKeys = worldEventDedupeKeys(turnNumber, changes)

  try {
    const events = await prisma.worldEvent.createManyAndReturn({
      // #377: a replayed turn re-offers rows it already wrote; the unique
      // index on (campaignId, dedupeKey) turns those into no-ops instead
      // of duplicates. Genuinely new rows in the same batch still land.
      skipDuplicates: true,
      data: changes.map((change, i) => ({
        campaignId,
        turnNumber,
        dedupeKey: dedupeKeys[i],
        type: typeFor(change),
        origin: change.origin ?? 'tick',
        actorType: actorTypeFor(change),
        targetType: change.entityType as WorldEventTargetType,
        targetId: change.entityId,
        targetName: change.entityName,
        field: change.field,
        previousValue: String(change.previousValue),
        newValue: String(change.newValue),
        reason: change.reason,
        significant: change.significant,
        importance: change.importance,
        checkKey: change.checkKey ?? null,
        wakeSourceType: change.wakeSourceType ?? null,
        originLocationId: change.originLocationId ?? null,
        relatedIds: change.relatedIds ?? [],
      })),
      select: { id: true, significant: true, dedupeKey: true },
    })

    // skipDuplicates makes createManyAndReturn return only the rows it
    // actually inserted, but this function's contract is "the events for
    // this batch" — #101's WITNESSED path needs ids for every significant
    // change so it can attach EventWitness rows. On a replay that skipped
    // some rows, the caller still has to see them: the original attempt
    // may well have died BETWEEN writing the events and writing their
    // witnesses, which is exactly the partial state the replay exists to
    // finish. Read back whatever was skipped.
    if (events.length < changes.length) {
      const existing = await prisma.worldEvent.findMany({
        where: {
          campaignId,
          dedupeKey: { in: dedupeKeys },
          id: { notIn: events.map((e) => e.id) },
        },
        select: { id: true, significant: true, dedupeKey: true },
      })
      console.log(`  ↩️  ${existing.length} world event(s) already recorded for turn ${turnNumber} — replay, not duplicated`)
      await linkCauses(campaignId, turnNumber, changes, dedupeKeys, [...events, ...existing])
      return { count: events.length, events: [...events, ...existing] }
    }

    await linkCauses(campaignId, turnNumber, changes, dedupeKeys, events)
    return { count: events.length, events }
  } catch (error) {
    console.error('⚠️ Failed to persist world events (non-critical):', error)
    return { count: 0, events: [] }
  }
}
