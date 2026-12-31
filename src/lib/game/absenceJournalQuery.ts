// src/lib/game/absenceJournalQuery.ts
// #445: the fog-gated read behind the absence journal, with two consumers.
//
// #396 built the journal off WorldEvent — "the record that has always covered
// every entity type, and that no player surface read" — and connected it to
// exactly one surface: the away-recap route, which renders it in the lobby.
// Nothing in src/lib/ai read it. So the AI still had no "what changed while
// you were gone" input, which was the stated point of building it.
//
// sceneIntro DID have an offscreen block, and it read TimelineEvent — the
// NARRATED feed, i.e. precisely the incomplete record #396 exists to replace.
// A clock advancing, a debt cascading, a war resolving: all in WorldEvent,
// none of them guaranteed a TimelineEvent row, so the opener could not reach
// for them.
//
// This lives in lib/game rather than inside the route so the second consumer
// is a CONSUMER and not a second copy of the fog rule. That rule is the part
// most easily got wrong (see the per-TYPE reasoning below), and this audit
// has already found several shared-invariant-with-voluntary-adoption bugs.

// #510 — THIS QUERY IS WHY NO WorldEvent ROW IS "WRITE-ONLY".
//
// An audit listed four insignificant event rows (an NPC's drifted
// disposition, a location's population shift, a contest quietly settling,
// a default-cascade wake tag) as write-only noise safe to stop emitting,
// having checked the handlers and the digest. Both of those do filter: the
// digest takes only significant + MAJOR rows, and every tick-side reader
// filters by `type` or by `significant`.
//
// The scan below filters by NEITHER. It takes every row in the window for
// any entity type that maps to a journal category, which is most of them,
// and buildAbsenceJournal's first pass then spends one of its slots on the
// best row in EACH category present — so an "insignificant" row can be the
// only thing representing its category and go straight in front of a
// player. The aggregate underneath counts them too, and that count is the
// "while you were away" total the recap shows.
//
// So: check this query before concluding a change is unread. Three of those
// four rows reach players through here; the fourth (FACTION_DEFAULT) is a
// deliberate negative discriminator — see factionDefaultDiscriminator.test.ts.

import { UNHEARD_DEATH } from './deathNews'
import { prisma } from '@/lib/prisma'
import { buildAbsenceJournal, MAX_JOURNAL_ENTRIES, type AbsenceJournal } from './absenceJournal'
import {
  DISCOVERY_GATED_ENTITY_TYPES,
  DISCOVERY_SOURCE_MODELS,
} from '@/lib/notifications/world-digest'
import { visibleTo, FOG_PRISMA_MODEL, type CampaignRole } from '@/lib/api/visibility'

/**
 * How many raw WorldEvent rows one reconstruction reads before selecting.
 *
 * #445: this is a SAMPLE bound, and the journal is now told so. The scan is
 * ordered newest-first, so a long absence's oldest events fall off the end —
 * and turnRange/totalEvents used to be computed from what survived, which
 * reported a thirty-day absence as roughly ten turns. The number shown was
 * wrong, not merely capped. The real window comes from the aggregate below,
 * which reads no rows at all.
 */
export const JOURNAL_SCAN_LIMIT = 400

/**
 * Reconstruct an absence from the durable record.
 *
 * Fog is applied per entity TYPE, not per id (#395). Only NPCs and factions
 * model discovery; a location, a clock, a quest, a war or a debt is not
 * something the party "learns exists", so testing those ids against a
 * discovered-entity set built from factions and NPCs would make every one of
 * them structurally unreachable — exactly the bug that hid weather and clocks
 * from the digest.
 *
 * The discovered set comes from visibleTo(), not a hand-written
 * `isDiscovered: true`, so a GM's own recap is not fogged from them and the
 * polarity is decided in one place (clocks gate on isHidden, inverted).
 */
export async function loadAbsenceJournal(
  campaignId: string,
  since: Date,
  role: CampaignRole,
  // #523: the mid-session pulse wants the same selection over a much
  // shorter window and far fewer lines. Parameterised rather than copied,
  // so coverage-first selection, the fog pass and the phrasing stay in one
  // place — buildAbsenceJournal has always taken this; only this wrapper
  // hardcoded it.
  maxEntries: number = MAX_JOURNAL_ENTRIES
): Promise<AbsenceJournal> {
  const scanWhere = { campaignId, createdAt: { gt: since }, NOT: UNHEARD_DEATH }

  // #524: the id set is built by iterating the SAME table the gate is
  // derived from, rather than naming models by hand.
  //
  // It used to be factions and NPCs only, while the gate
  // (DISCOVERY_GATED_ENTITY_TYPES) already covered the four LOCATION*
  // types — so every location event was tested against a set that could
  // never contain a location id, and all of them were dropped. That is
  // #432's blackout, alive in this file: the module doc above complains
  // that weather was unreconstructible from any player surface, and it
  // still was, here, for this reason. The same change gates clocks, which
  // were passing through unfiltered in the other direction.
  const [events, ...idSets] = await Promise.all([
    prisma.worldEvent.findMany({
      where: scanWhere,
      orderBy: [{ turnNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: JOURNAL_SCAN_LIMIT,
      select: {
        id: true, turnNumber: true, createdAt: true, targetType: true,
        targetId: true, targetName: true, field: true,
        significant: true, importance: true,
      },
    }),
    ...DISCOVERY_SOURCE_MODELS.map((model) =>
      (
        prisma[FOG_PRISMA_MODEL[model]] as {
          findMany: (args: unknown) => Promise<Array<{ id: string }>>
        }
      ).findMany({ where: { campaignId, ...visibleTo(model, role) }, select: { id: true } })
    ),
  ])

  const discoveredIds = new Set(idSets.flat().map((e) => e.id))
  const gated = new Set<string>(DISCOVERY_GATED_ENTITY_TYPES)
  const visible = events.filter((e) => (gated.has(e.targetType) ? discoveredIds.has(e.targetId) : true))

  // #445: the true window, measured rather than inferred from the sample.
  //
  // Fogged the same way `visible` is, so the count a player sees matches the
  // events they would have been allowed to see — a total that included
  // undiscovered NPCs would leak their existence as a number. One aggregate
  // over an indexed range, so it stays O(1) rows read no matter how long the
  // absence.
  const window = await prisma.worldEvent.aggregate({
    where: {
      ...scanWhere,
      OR: [
        { targetType: { notIn: [...DISCOVERY_GATED_ENTITY_TYPES] } },
        { targetId: { in: [...discoveredIds] } },
      ],
    },
    _count: { _all: true },
    _min: { turnNumber: true },
    _max: { turnNumber: true },
  }).catch((err: unknown) => {
    // Degrades to the sample-derived numbers rather than failing the recap:
    // an approximate range is worse than a real one and far better than no
    // "while you were away" at all.
    console.error('Absence-window aggregate failed (non-critical):', err)
    return null
  })

  const windowTotals = window && window._count._all > 0
    ? {
        totalEvents: window._count._all,
        turnRange:
          window._min.turnNumber !== null && window._max.turnNumber !== null
            ? { from: window._min.turnNumber, to: window._max.turnNumber }
            : null,
      }
    : undefined

  return buildAbsenceJournal(visible, maxEntries, windowTotals)
}
