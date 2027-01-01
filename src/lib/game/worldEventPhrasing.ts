// src/lib/game/worldEventPhrasing.ts
//
// How a WorldEvent is NAMED to players, in one place (#522).
//
// Two independent problems make this a module rather than a renderer's
// business, and they pull in the same direction:
//
//  1. **WorldEvent.reason is unshowable.** It is the simulation's own
//     account of why it made a call, and api/campaigns/[id]/world-events
//     is admin-gated precisely because it "can reference GM-only state (a
//     hidden faction's scheme, an undiscovered NPC's plan) the same way
//     gmNotes can". Every player-facing read of this table therefore has
//     to say what moved WITHOUT the field that says why. That leaves the
//     structured columns, which need turning into sentences somewhere.
//
//  2. **The raw columns read as a spreadsheet.** Tick deltas are small
//     integers (logisticsTick's worked slot is +2; factionTick's ENRICH is
//     +4). A feed of "resources 42 -> 44" is a worse answer than showing
//     nothing: it makes a world that is genuinely alive look like a
//     ledger, and it invites players to optimise numbers the design
//     deliberately keeps off-screen. So previousValue/newValue are read
//     for their DIRECTION and then discarded.
//
// FOUR readers share this, and the fourth is why the table is shaped the
// way it is. #396's absence journal already had a phrasing table for this
// column — FIELD_LINES, keyed on the bare `field`, with the same reasoning
// written above it ("WorldEvent.reason is GM-GRADE... nothing below ever
// touches reason") and, before it, world-digest.ts's per-field templates.
// This module shipped as a second one. Two tables phrasing the same column
// for players is precisely what consequenceLabels.ts's own comment
// forbids: "a label that must be identical in two renderers is not a
// component's business."
//
// So FIELD_LINES moved here, and there are now two layers rather than two
// tables:
//
//   PHRASINGS   keyed on `targetType.field`, and can therefore read a
//               DIRECTION off the value columns and distinguish the same
//               field on different entity types.
//   FIELD_LINES keyed on the bare `field`, for the cases where the field
//               means the same thing wherever it appears, and where the
//               caller has no values to read a direction from. This is
//               #396's reviewed copy, kept verbatim.
//
// The type layer wins when it matches, because it is strictly better
// informed. The journal keeps its own CATEGORY_FALLBACK on top of both —
// that one is keyed on an AbsenceCategory, which is a journal concept and
// not a property of the event.
//
// Dependency-free (no Prisma, no React) so a 'use client' component and a
// route handler can share the vocabulary — the same split as
// visibility.ts, worldStateChanges.ts and campaignHealthBands.ts.

import { LAWS, LAW_KINDS } from './laws'

/**
 * Which way a numeric field moved. 'unknown' covers every non-numeric
 * change — a weather string, a boolean flag, a plan swap — where the fact
 * of the change is the whole content and there is no direction to read.
 */
export type ChangeDirection = 'up' | 'down' | 'flat' | 'unknown'

/**
 * Coarse grouping for the UI to hang an icon or a section heading on.
 * Deliberately broader than WorldEventTargetType: a player thinks in
 * "someone", "somewhere", "a war", not in the eleven entity types the tick
 * handlers are organised by.
 */
export type WorldEventKind = 'power' | 'territory' | 'war' | 'people' | 'place' | 'thread'

export interface PhrasedWorldEvent {
  /** One player-facing sentence. Never contains a raw value or a reason. */
  text: string
  kind: WorldEventKind
}

/** The columns phrasing reads. A subset of WorldEvent, so a caller can
 *  select narrowly and cannot accidentally pass `reason` in. */
export interface PhraseableEvent {
  /** `${targetType.toLowerCase()}.${field}` — see tick/worldEventLog.ts's typeFor. */
  type: string
  targetName: string
  previousValue?: string | null
  newValue?: string | null
}

/**
 * Read a direction out of the two value columns.
 *
 * Both columns are `String?` in the schema regardless of the underlying
 * field's type, so "did this go up" is a parse, not a comparison. A pair
 * that does not parse as two numbers is 'unknown' rather than 'flat':
 * "stormy" -> "clear" genuinely changed, and calling that flat would drop
 * a real event.
 */
export function changeDirection(
  previousValue?: string | null,
  newValue?: string | null
): ChangeDirection {
  const before = Number(previousValue)
  const after = Number(newValue)
  if (previousValue == null || newValue == null) return 'unknown'
  if (!Number.isFinite(before) || !Number.isFinite(after)) return 'unknown'
  if (after > before) return 'up'
  if (after < before) return 'down'
  return 'flat'
}

/**
 * A phrasing for one event type.
 *
 * `up`/`down` are only consulted for fields that have a direction; a
 * field whose change is its own content (a declared war, a spawned
 * thread) supplies `flat` alone and ignores the values entirely.
 */
interface Phrasing {
  kind: WorldEventKind
  up?: (name: string) => string
  down?: (name: string) => string
  /** Used when there is no direction to read, and as the fallback. */
  flat?: (name: string) => string
  /** Where the new value itself is the news. Anything unlisted falls to `flat`, or silence. */
  values?: Record<string, (name: string) => string>
}

/**
 * The vocabulary, keyed on WorldEvent.type.
 *
 * ABSENT MEANS SILENT, and that is the safety property: a tick handler
 * that starts writing a new field reaches players as nothing at all until
 * someone writes a sentence for it here. The alternative — a generic
 * "faction.beliefVector changed" fallback — would leak internal field
 * names into the fiction the first time anyone added a handler, which is
 * exactly the kind of decay a lookup table makes visible instead.
 *
 * Several types are deliberately mapped to nothing and listed in
 * SILENT_TYPES below rather than merely omitted, so the distinction
 * between "no sentence yet" and "decided not to show this" survives.
 */
const PHRASINGS: Record<string, Phrasing> = {
  // --- factions: standing in the world ---
  'faction.resources': {
    kind: 'power',
    up: (n) => `${n} has grown wealthier.`,
    down: (n) => `${n}'s coffers are thinning.`,
    // Flat forms are LAST resort now, reached only when the field layer
    // has no entry for the field. Kept on the directional entries anyway:
    // a field that loses its FIELD_LINES line later should degrade to a
    // sentence rather than to a category fallback.
    flat: (n) => `${n}'s fortunes shifted.`,
  },
  'faction.stability': {
    kind: 'power',
    up: (n) => `${n} has steadied itself.`,
    down: (n) => `${n} is fraying at the edges.`,
    flat: (n) => `${n}'s footing changed.`,
  },
  'faction.influence': {
    kind: 'power',
    up: (n) => `${n}'s reach is widening.`,
    down: (n) => `${n}'s reach is narrowing.`,
    flat: (n) => `${n}'s reach has shifted.`,
  },
  'faction.threat': {
    kind: 'power',
    up: (n) => `${n} has become more dangerous.`,
    down: (n) => `${n} has become less of a danger.`,
    flat: (n) => `${n} is regarded differently now.`,
  },
  'faction.aidRefused': { kind: 'power', flat: (n) => `${n} has turned away an ally in need.` },
  'faction.debt': {
    kind: 'power',
    up: (n) => `${n} has fallen deeper into obligation.`,
    down: (n) => `${n} has settled some of what it owed.`,
    flat: (n) => `What ${n} owes has changed.`,
  },
  'faction.collapsed': {
    kind: 'power',
    flat: (n) => `${n} has come apart.`,
  },

  'faction.military': {
    kind: 'power',
    up: (n) => `${n} is gathering its strength.`,
    down: (n) => `${n}'s ranks are thinning.`,
  },
  'faction.goal': {
    kind: 'power',
    values: {
      EXPAND: (n) => `${n} has set its sights on new ground.`,
      DESTABILIZE_RIVAL: (n) => `${n} is spoiling for a fight.`,
      ENRICH: (n) => `${n} has turned to building its wealth.`,
      DEFEND: (n) => `${n} is bracing for trouble.`,
      CONSOLIDATE: (n) => `${n} is putting its own house in order.`,
    },
    flat: (n) => `${n} is pursuing something new.`,
  },
  // Not with whom: the fog check sees only the row's own target. A reader
  // that has checked the other side too can add the name (eventTrace.ts).
  'faction.relationship': {
    kind: 'power',
    values: {
      ALLY: (n) => `${n} has gained an ally.`,
      RIVAL: (n) => `${n} has made an enemy.`,
      NEUTRAL: (n) => `${n} has let an old tie go cold.`,
    },
  },

  'faction.testimony': {
    kind: 'power',
    up: (n) => `Someone has put in a good word inside ${n}.`,
    down: (n) => `Someone has been airing a grievance inside ${n}.`,
    flat: (n) => `Someone has been telling stories inside ${n}.`,
  },

  // --- factions: ground ---
  'faction.territoryClaimed': {
    kind: 'territory',
    flat: (n) => `${n} has taken new ground.`,
  },
  'faction.territoryContested': {
    kind: 'territory',
    flat: (n) => `${n}'s hold on its ground is being challenged.`,
  },

  // --- factions: war ---
  // Four separate types rather than one: warTick writes them at different
  // moments and a player reading a feed wants the difference between
  // "started one" and "got dragged into one".
  'faction.warDeclared': { kind: 'war', flat: (n) => `${n} has declared war.` },
  'faction.warJoined': { kind: 'war', flat: (n) => `${n} has joined a war already under way.` },
  'faction.armyRaised': { kind: 'war', flat: (n) => `The army of ${n} has set out for the war.` },
  'faction.armyArrived': { kind: 'war', flat: (n) => `The army of ${n} has reached the fighting.` },
  'faction.armyPassed': { kind: 'war', flat: (n) => `The army of ${n} has come through and lived off the land.` },
  'faction.battle': { kind: 'war', flat: (n) => `${n} has won a battle.` },
  'faction.armyHome': { kind: 'war', flat: (n) => `The army of ${n} is home again.` },
  'faction.warLeft': { kind: 'war', flat: (n) => `${n} has left somebody else's war.` },
  'faction.peaceOffered': { kind: 'war', flat: (n) => `${n} has offered its enemy peace.` },
  'faction.peaceRefused': { kind: 'war', flat: (n) => `${n} has turned down an offer of peace.` },
  'faction.peaceMade': { kind: 'war', flat: (n) => `${n} has made peace.` },
  'faction.pactMade': { kind: 'power', flat: (n) => `${n} has sworn a pact.` },
  'faction.pactOffered': { kind: 'power', flat: (n) => `${n} has offered somebody a pact.` },
  'faction.pactRefused': { kind: 'power', flat: (n) => `${n} has turned down a pact.` },
  'faction.pactKept': { kind: 'power', flat: (n) => `${n} has kept its word to the end.` },
  'faction.pactCalled': { kind: 'war', flat: (n) => `${n} has called on those sworn to defend it.` },
  'faction.pactBroken': { kind: 'power', flat: (n) => `${n} has broken its word.` },
  'faction.warEnded': { kind: 'war', flat: (n) => `${n}'s war has ended.` },
  'faction.warResolved': { kind: 'war', flat: (n) => `${n}'s war has been decided.` },

  // --- factions: ambitions ---
  // Phrased without naming the object of the ambition. The ambition's
  // target may itself be undiscovered, and the fog helper gates the row's
  // OWN target, not whatever that target is pointed at.
  'faction.ambitionCommitted': {
    kind: 'power',
    flat: (n) => `${n} has committed itself to something larger.`,
  },
  'faction.ambitionTargeted': {
    kind: 'power',
    flat: (n) => `${n} has drawn someone's attention.`,
  },
  'faction.ambitionResolved': {
    kind: 'power',
    flat: (n) => `${n}'s ambition has run its course.`,
  },

  // --- factions: how they are run ---
  'faction.lawEnacted': { kind: 'power', values: Object.fromEntries(LAW_KINDS.map((kind) => [kind, (n: string) => `${n} now lives under ${LAWS[kind].label.toLowerCase()}.`])) },
  'faction.borderTrade': {
    kind: 'power',
    values: {
      CUT: (n) => `${n} has lost trade to a neighbor's closed borders.`,
      FLOWING: (n) => `${n} is growing richer on trade with a neighbor.`,
      HELD: (n) => `${n} cannot get its goods past a neighbor's closed borders.`,
    },
  },
  'faction.lawRepealed': { kind: 'power', flat: (n) => `${n} has done away with one of its laws.` },
  'faction.petition': { kind: 'power', flat: (n) => `Somebody in ${n} has put a request to its leader.` },
  'faction.petitionRefused': { kind: 'power', flat: (n) => `${n} has turned down one of its own.` },
  'faction.challenge': { kind: 'power', flat: (n) => `Somebody in ${n} wants to lead it.` },
  'faction.challengeSettled': {
    kind: 'power',
    values: {
      HELD: (n) => `The leader of ${n} has seen off a challenge.`,
      BOUGHT_OFF: (n) => `The leader of ${n} has seen off a challenge.`,
      CAST_OUT: (n) => `The leader of ${n} has seen off a challenge.`,
    },
    flat: (n) => `${n} has changed hands.`,
  },
  'faction.leadership': { kind: 'power', flat: (n) => `${n} answers to new leadership now.` },

  // --- people ---
  'character.promiseKept': { kind: 'people', flat: (n) => `${n} kept their word.` },
  'character.promiseFailed': { kind: 'people', flat: (n) => `${n} could not keep a promise.` },
  'character.promiseBroken': { kind: 'people', flat: (n) => `${n} broke their word.` },
  'character.favorRepaid': { kind: 'people', flat: (n) => `${n} repaid a favor.` },
  'character.favorRefused': { kind: 'people', flat: (n) => `${n} would not repay a favor.` },
  'npc.promiseKept': { kind: 'people', flat: (n) => `${n} kept a promise.` },
  'npc.promiseBroken': { kind: 'people', flat: (n) => `${n} broke their word.` },
  'npc.caughtLying': { kind: 'people', flat: (n) => `${n} was caught in a lie.` },
  'character.slander': { kind: 'people', flat: (n) => `People are saying ugly things about ${n}.` },
  'npc.secretExposed': { kind: 'people', flat: (n) => `What ${n} was hiding has come out.` },
  'character.secretExposed': { kind: 'people', flat: (n) => `What ${n} was hiding has come out.` },
  'faction.secretExposed': { kind: 'power', flat: (n) => `What ${n} was hiding has come out.` },
  'npc.isAlive': { kind: 'people', values: { deceased: (n) => `${n} is dead.` } },
  'npc.currentLocation': { kind: 'people', flat: (n) => `${n} has moved on.` },
  'npc.currentPlan': { kind: 'people', flat: (n) => `${n} is set on something new.` },
  'npc.goal': { kind: 'people', flat: (n) => `${n} has turned to a new purpose.` },
  'npc.goalCompleted': {
    kind: 'people',
    flat: (n) => `${n} has finished what they set out to do.`,
  },
  'npc.factionRole': {
    kind: 'people',
    flat: (n) => `${n}'s standing among their own has changed.`,
  },
  // Not who they went to: the row's own target is all the fog check sees.
  'npc.allegiance': { kind: 'people', flat: (n) => `${n} answers to someone new.` },
  'npc.jointScheme': { kind: 'people', flat: (n) => `${n} has found an accomplice.` },
  'npc.relationship': { kind: 'people', flat: (n) => `${n}'s ties to someone have shifted.` },
  // Disposition is held toward a specific party, and the row does not say
  // which. "warmer toward you" would be a guess, and wrong whenever the
  // shift was toward a faction or another NPC.
  'npc.disposition': {
    kind: 'people',
    up: (n) => `${n}'s mood has softened.`,
    down: (n) => `${n}'s mood has hardened.`,
    flat: (n) => `${n} regards things differently now.`,
  },

  // --- places ---
  'location_weather.weather': { kind: 'place', flat: (n) => `The weather over ${n} has turned.` },
  'location_condition.conditionScore': {
    kind: 'place',
    up: (n) => `${n} is recovering.`,
    down: (n) => `${n} is in worse shape than it was.`,
    flat: (n) => `${n} is not in the state you left it.`,
  },
  'location_population.population': {
    kind: 'place',
    up: (n) => `${n} is more crowded than it was.`,
    down: (n) => `${n} is emptier than it was.`,
    flat: (n) => `People moved through ${n} — it is busier or emptier than it was.`,
  },
  'quest.offered': { kind: 'place', flat: (n) => `Somebody is asking for help: ${n}.` },
  'location.supply': {
    kind: 'place',
    values: {
      CUT: (n) => `Goods have stopped reaching ${n}.`,
      FLOWING: (n) => `Goods are reaching ${n} again.`,
    },
  },
  'location_population.homecoming': {
    kind: 'place',
    flat: (n) => `People are coming home to ${n}.`,
  },
  'location_population.populationFlight': {
    kind: 'place',
    flat: (n) => `People are leaving ${n}.`,
  },

  // --- threads (Clock, as /world names it) ---
  'clock.spawned': { kind: 'thread', flat: (n) => `Something new is in motion: ${n}.` },
  'clock.currentTicks': {
    kind: 'thread',
    up: (n) => `${n} has drawn closer.`,
    down: (n) => `${n} has been pushed back.`,
    flat: (n) => `The thread on ${n} moved.`,
  },
}

/**
 * Types that exist, are written every turn, and are deliberately NOT
 * shown to players — recorded here so the next reader can tell a decision
 * from an oversight.
 *
 *  - faction.agendaContinued: the tick noting that nothing changed. Real
 *    for the simulation, noise in a feed.
 *  - faction.beliefVector: beliefTick's internal drift numbers, with no
 *    fictional reading at all.
 *  - faction.clockResolutionEffect: plumbing — the mechanical follow-on
 *    from a resolved clock, which surfaces as its own effects anyway.
 *  - npc.secretShared: that somebody confided at all is the secret.
 *  - leverageUsed: only the two of them know (leverage.ts).
 */
export const SILENT_TYPES = new Set([
  'faction.agendaContinued',
  // The quest page says it.
  'quest.lapsed',
  'faction.beliefVector',
  'faction.clockResolutionEffect',
  'npc.secretShared',
  'npc.leverageUsed',
  'character.leverageUsed',
])

/**
 * The second layer: #396's FIELD_LINES, keyed on the bare `field` and
 * moved here verbatim rather than rewritten.
 *
 * These cover fields that mean the same thing on every entity type they
 * appear on, including several the type layer above has no key for at all
 * (`founded`, `leader`, `status` — written against QUEST and WAR targets,
 * which the tick handlers reach through paths the type table does not
 * enumerate). Arrays because the journal selects deterministically among
 * variants; all of them happen to hold one line today.
 *
 * `kind` is assigned per field so a caller that groups by kind gets
 * something sensible out of this layer too.
 */
const FIELD_LINES: Record<string, { kind: WorldEventKind; texts: Array<(name: string) => string> }> = {
  // #396's line was `${n} went to war while you were away.` — true of a
  // recap and false in the chronicle, which reads the same table. The two
  // absence-voiced lines in this set are neutralised rather than
  // duplicated per caller; nothing here may assume the reader was gone.
  warDeclared: { kind: 'war', texts: [(n) => `${n} went to war.`] },
  battle: { kind: 'war', texts: [(n) => `${n} won a battle.`] },
  pactMade: { kind: 'power', texts: [(n) => `${n} swore a pact.`] },
  pactBroken: { kind: 'power', texts: [(n) => `${n} broke its word.`] },
  peaceMade: { kind: 'war', texts: [(n) => `${n} made peace.`] },
  warLeft: { kind: 'war', texts: [(n) => `${n} left the war.`] },
  warResolved: { kind: 'war', texts: [(n) => `${n}'s war came to an end.`] },
  warEnded: { kind: 'war', texts: [(n) => `${n}'s war came to an end.`] },
  collapsed: { kind: 'power', texts: [(n) => `${n} fell apart entirely.`] },
  founded: { kind: 'power', texts: [(n) => `${n} rose to prominence.`] },
  leader: { kind: 'people', texts: [(n) => `${n} answers to new leadership now.`] },
  leadership: { kind: 'people', texts: [(n) => `${n} answers to new leadership now.`] },
  factionRole: { kind: 'people', texts: [(n) => `${n} answers to new leadership now.`] },
  resources: { kind: 'power', texts: [(n) => `${n}'s fortunes shifted.`] },
  stability: { kind: 'power', texts: [(n) => `${n}'s footing changed.`] },
  weather: { kind: 'place', texts: [(n) => `The weather over ${n} turned.`] },
  conditionScore: { kind: 'place', texts: [(n) => `${n} is not in the state it was.`] },
  population: {
    kind: 'place',
    texts: [(n) => `People moved through ${n} — it is busier or emptier than it was.`],
  },
  currentTicks: { kind: 'thread', texts: [(n) => `The thread on ${n} moved closer to striking.`] },
  status: { kind: 'power', texts: [(n) => `${n}'s standing changed.`] },
  giver: { kind: 'thread', texts: [(n) => `Whoever first asked for ${n} is gone.`] },
  rumor: { kind: 'thread', texts: [(n) => `People are talking about ${n}.`] },
  goal: { kind: 'people', texts: [(n) => `${n} is pursuing something new.`] },
}

/** The field half of a `targetType.field` type key. */
function fieldOf(type: string): string {
  const dot = type.indexOf('.')
  return dot === -1 ? type : type.slice(dot + 1)
}

/**
 * Every sentence this module would accept for one event, most specific
 * first, or null when it has none.
 *
 * Exposed alongside phraseWorldEvent for the one caller that wants to pick
 * among variants itself: the absence journal selects deterministically on
 * the event's own id, so the same absence always reads the same way.
 * Keeping that selection at the call site means this module does not need
 * a hashing dependency.
 */
export function phraseWorldEventVariants(
  event: PhraseableEvent
): { texts: string[]; kind: WorldEventKind } | null {
  if (SILENT_TYPES.has(event.type)) return null

  const name = event.targetName?.trim()
  // Every sentence here is built around a name, and `"'s coffers are
  // thinning"` is not worth showing anyone.
  if (!name) return null

  const phrasing = PHRASINGS[event.type]

  // The type layer wins ONLY when it actually read a direction, which is
  // the one thing it knows that the field layer cannot.
  //
  // This ordering is the fix for a regression the first version shipped.
  // `phrasing.flat` used to sit in this chain, so for any caller that
  // selects no values — the absence journal selects none — the type
  // layer's flat form shadowed the migrated FIELD_LINES entirely. Four of
  // #396's reviewed lines silently changed wording, and the commit
  // claiming otherwise was wrong. It also left most of FIELD_LINES dead
  // code: reachable only for the handful of fields the type layer has no
  // key for at all.
  const direction = changeDirection(event.previousValue, event.newValue)
  const directional =
    (direction === 'up' && phrasing?.up) || (direction === 'down' && phrasing?.down) || null
  if (directional && phrasing) return { texts: [directional(name)], kind: phrasing.kind }

  if (phrasing?.values) {
    const said = phrasing.values[event.newValue ?? '']
    const line = said ?? phrasing.flat
    return line ? { texts: [line(name)], kind: phrasing.kind } : null
  }

  const byField = FIELD_LINES[fieldOf(event.type)]
  if (byField) return { texts: byField.texts.map((t) => t(name)), kind: byField.kind }

  // Last resort: a type the field layer does not know, with no direction
  // to read. `npc.jointScheme` and `clock.spawned` live here.
  if (phrasing?.flat) return { texts: [phrasing.flat(name)], kind: phrasing.kind }

  return null
}

/**
 * Turn one event into a sentence, or null when it has no player-facing
 * phrasing.
 *
 * Null is a normal outcome, not an error: callers drop the row, or supply
 * their own fallback. Fails closed on a type neither layer knows, for the
 * reason PHRASINGS' own comment gives.
 */
export function phraseWorldEvent(event: PhraseableEvent): PhrasedWorldEvent | null {
  const variants = phraseWorldEventVariants(event)
  if (!variants) return null
  return { text: variants.texts[0], kind: variants.kind }
}

/** Every type with a sentence in the first layer. Exported for the guard
 *  test that keeps this table and the tick handlers' own vocabulary from
 *  drifting apart. */
export function phrasedTypes(): string[] {
  return Object.keys(PHRASINGS)
}

/** Every bare field the second layer phrases. Same purpose. */
export function phrasedFields(): string[] {
  return Object.keys(FIELD_LINES)
}
