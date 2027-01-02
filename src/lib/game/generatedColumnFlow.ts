// src/lib/game/generatedColumnFlow.ts
//
// The declared chain for each generated-once-then-frozen column.
//
// ## Why a manifest and not another heuristic
//
// Three defects in one week were the same shape, and none of them was
// "nobody wrote this column" — a heuristic can catch that, and
// columnWiring.test.ts does. These were subtler: the RIGHT field reaching the
// WRONG set of consumers.
//
//   - Campaign.advancementTrack was written by the backfill route and by
//     reseedWorld, and not by campaignCreation — the one path that creates
//     every campaign. Two writers existed, so "does anything write it" was
//     satisfied, and the feature was still inert for everyone.
//   - The same column reached the character sheet and not the snapshot
//     modal's route, so one surface rendered progression and the other showed
//     nothing.
//   - It reached the world-generation prompt and never the scene prompt, so
//     the GM resolving play was never told the ladder existed and could not
//     move anyone along it.
//
// No amount of pattern-matching separates "this consumer deliberately does
// not need the field" from "somebody forgot". That distinction is a design
// fact, so it has to be written down. This file is where it is written down,
// and the test beside it checks the writing against the code in BOTH
// directions — a declared file that stopped participating fails, and a file
// that started participating without being declared fails too.
//
// That second direction is the point. Adding a consumer forces you to open
// this file, which forces you to look at the whole chain, which is the moment
// somebody would have noticed campaignCreation missing from the list.
//
// ## Why only this family
//
// These five columns share the property that makes their failures invisible:
// NULL IS A MEANINGFUL VALUE. Null corruptionTheme means "this universe has
// no power-at-a-cost concept". Null advancementTrack means "no rank ladder".
// So a column left null because a link is missing is indistinguishable from
// one left null because the generator honestly said no — and the reassuring
// reading is the one people act on. A column whose absence throws does not
// need this.

/** What a file does with the column. */
export type FlowRole =
  /** Produces the value (an AI generator, or a deterministic builder). */
  | 'generate'
  /** Writes it when the owning row is first created. */
  | 'persist'
  /** Writes it for rows that predate the column. */
  | 'backfill'
  /** Puts it into a payload some other process or surface can see. */
  | 'deliver'
  /** Renders it, or feeds it to a prompt, or branches on it. */
  | 'consume'

/**
 * A file's part in the chain.
 *
 * `evidence` exists because file-level participation is not enough. When the
 * rank ladder was cut out of the scene-prompt request builder, that file still
 * mentioned `advancementTrack` in the surrounding code, so "does this file
 * participate" stayed true while the delivery link was gone — which is the
 * precise defect this manifest is for. Evidence makes the LINK checkable, not
 * merely the file's involvement.
 *
 * Evidence is structured, not a source substring. The first version embedded
 * formatting ('campaign: { advancementTrack'), which Prettier or a rename
 * would break — refactor-hostile in a check that exists to survive refactors.
 *
 *  - prisma-write / prisma-read: verified against the wiring engine's
 *    symbol-level record for this (Campaign, column) in this file — the same
 *    fact Gate 1 runs on. Use for handoffs that ARE database access.
 *  - payload-key: an object-literal property with this name exists in the
 *    file (AST, comment- and format-proof). Use for request/response fields.
 *  - string-key: a string/template literal in the file contains this text.
 *    Use for prompt tags the model is told about ('advancement_track').
 *
 * Roles `persist` and `backfill` are checked as prisma-write even without
 * explicit evidence — role semantics carry the guarantee, not annotations.
 */
export type Evidence =
  | { kind: 'prisma-write' }
  | { kind: 'prisma-read' }
  | { kind: 'payload-key'; key: string }
  | { kind: 'string-key'; key: string }

/**
 * One entry may carry SEVERAL pieces of evidence, all of which must hold —
 * added after a mutation slipped through a single-evidence check: cutting the
 * character route's response payload left its `select` read intact, so
 * `prisma-read` evidence stayed green while the delivery it was supposed to
 * pin was gone. A read that goes nowhere is not a delivery; pinning both the
 * read AND the response payload key is what makes the link checkable.
 */
export type FlowEntry = FlowRole | { role: FlowRole; evidence: Evidence | Evidence[] }

export function roleOf(entry: FlowEntry): FlowRole {
  return typeof entry === 'string' ? entry : entry.role
}

export function evidenceOf(entry: FlowEntry): Evidence[] {
  if (typeof entry === 'string') return []
  return Array.isArray(entry.evidence) ? entry.evidence : [entry.evidence]
}

export interface DataFlow {
  /** Model.column, for messages. */
  fact: string
  /** The identifier as it appears in source. */
  symbol: string
  /** What breaks, concretely, when a link is missing. */
  why: string
  /** Every file that participates, and in what role. */
  roles: Record<string, FlowEntry>
  /**
   * Roles this column deliberately does not have, each with a reason.
   *
   * An empty stage is either a defect or a decision, and the only difference
   * is whether someone wrote down which. Silence defaults to defect.
   */
  waived?: Partial<Record<FlowRole, string>>
}

export const GENERATED_COLUMN_FLOWS: DataFlow[] = [
  {
    fact: 'Campaign.advancementTrack',
    symbol: 'advancementTrack',
    why:
      'Null renders no progression at all, which is also the correct output for a universe ' +
      'with no rank ladder. A missing link therefore looks exactly like an honest answer.',
    roles: {
      'src/lib/ai/worldExtras.ts': 'generate',
      'src/lib/game/campaignCreation.ts': { role: 'persist', evidence: { kind: 'prisma-write' } },
      'src/lib/game/worldExtrasBackfill.ts': 'backfill',
      'src/lib/game/rankNeeds.ts': 'backfill',
      'src/lib/game/worldIdentity.ts': 'backfill',
      'src/lib/game/worldUpdate/missing.ts': 'consume',
      'src/lib/lore/reseedWorld.ts': 'backfill',
      'src/app/api/campaigns/[id]/characters/[characterId]/route.ts': {
        role: 'deliver',
        // Both halves: the column is READ from the campaign row AND a
        // `campaign` payload is shipped in the response. Either alone can
        // survive the other's removal.
        evidence: [{ kind: 'prisma-read' }, { kind: 'payload-key', key: 'campaign' }],
      },
      // #490: publishing reads the column into a world snapshot, and
      // forking replays that snapshot through campaignCreation's own
      // persist step above — so the chain continues rather than ending
      // here.
      'src/app/api/campaigns/[id]/publish/route.ts': 'deliver',
      'src/lib/worlds/worldSnapshot.ts': 'consume',
      'src/lib/ai/sceneResolutionRequest.ts': { role: 'deliver', evidence: { kind: 'payload-key', key: 'advancement_track' } },
      'src/components/character/CharacterSheetDisplay.tsx': 'consume',
      'src/lib/game/characterSheet.ts': 'consume',
      'src/components/character/CharacterSnapshotModal.tsx': 'consume',
      'src/lib/game/worldUpdaters/characters.ts': 'consume',
      'src/lib/game/stateUpdater.ts': 'consume',
      'src/lib/game/characterCreation.ts': 'consume',
      // Writing another origin card in place of a taken one.
      'src/lib/game/takenCards.ts': 'consume',
      'src/lib/ai/originCard.ts': 'consume',
      // Which rank each origin card begins at, and the cards as players pick them.
      'src/lib/game/cardStarts.ts': 'consume',
      // What a rank is built on, offered to be tapped.
      'src/lib/game/rankPowers.ts': 'consume',
      'src/app/api/campaigns/[id]/archetypes/route.ts': 'consume',
      // The creation wizard's established-start section: the campaign page
      // hands the track down as a prop, and the form renders the rank picker
      // and slot-group counters from it. Declared the day they were added —
      // by this check failing on its own pull request, which is precisely
      // the moment it exists for.
      // Participation-level only: the handoff is a JSX attribute
      // (advancementTrack={campaign.advancementTrack}), which is not an
      // object-literal property, and that attribute is the file's sole
      // mention of the symbol — so the participation check itself covers
      // removal of the prop.
      'src/app/campaigns/[id]/page.tsx': 'deliver',
      'src/components/forms/EnhancedCreateCharacterForm.tsx': 'consume',
    },
  },
  {
    fact: 'Campaign.harmTheme',
    symbol: 'harmTheme',
    why:
      'Null means the campaign never named its harm track and the built-in wording stands in — ' +
      'indistinguishable from a broken link, and the wrong one is the reassuring one.',
    roles: {
      'src/lib/ai/worldExtras.ts': 'generate',
      'src/lib/game/campaignCreation.ts': { role: 'persist', evidence: { kind: 'prisma-write' } },
      'src/lib/game/worldExtrasBackfill.ts': 'backfill',
      'src/lib/game/worldUpdate/missing.ts': 'consume',
      'src/app/api/campaigns/[id]/characters/[characterId]/route.ts': 'deliver',
      'src/components/character/CharacterSheetDisplay.tsx': 'consume',
      'src/lib/game/characterSheet.ts': 'consume',
      'src/components/character/CharacterSnapshotModal.tsx': 'consume',
      // The campaign GET returns every scalar column, so this page has it
      // without a select; the roster turns it into a status word.
      'src/app/campaigns/[id]/page.tsx': 'deliver',
      'src/components/campaigns/lobby/CharacterRoster.tsx': 'consume',
    },
  },
  {
    fact: 'Campaign.corruptionTheme',
    symbol: 'corruptionTheme',
    why: 'Null disables the corruption track entirely — indistinguishable from a broken link.',
    roles: {
      'src/lib/ai/worldExtras.ts': 'generate',
      'src/lib/game/campaignCreation.ts': { role: 'persist', evidence: { kind: 'prisma-write' } },
      'src/lib/game/worldExtrasBackfill.ts': 'backfill',
      'src/lib/game/worldUpdate/missing.ts': 'consume',
      'src/lib/lore/reseedWorld.ts': 'backfill',
      'src/components/admin/sections/NarrationSection.tsx': 'consume',
      'src/components/admin/sections/types.ts': 'consume',
      'src/lib/ai/sceneResolutionRequest.ts': { role: 'deliver', evidence: { kind: 'payload-key', key: 'corruption_theme' } },
      'src/lib/game/stateUpdater.ts': 'deliver',
      'src/components/character/CharacterSheetDisplay.tsx': 'consume',
      'src/lib/game/characterSheet.ts': 'consume',
      'src/lib/game/resolution.ts': 'consume',
      // #479: the starting-location gate branches on the theme, because a
      // gate left on a row in a re-themed or imported campaign must not
      // silently refuse a character creation — the same hasCorruptionTheme
      // check every other gate makes.
      'src/lib/game/characterCreation.ts': 'consume',
      'src/lib/game/worldUpdaters/bargainOffers.ts': 'consume',
      'src/lib/game/worldUpdaters/characters.ts': 'consume',
      'src/lib/game/worldUpdaters/quests.ts': 'consume',
      // #490: publishing reads the column into a world snapshot, and
      // forking replays that snapshot through campaignCreation's own
      // persist step above — so the chain continues rather than ending
      // here.
      'src/app/api/campaigns/[id]/publish/route.ts': 'deliver',
      'src/lib/worlds/worldSnapshot.ts': 'consume',
    },
  },
  {
    fact: 'Campaign.statLabels',
    symbol: 'statLabels',
    why:
      'Null falls back to the engine default stat names, so a broken link degrades to generic ' +
      'labels rather than to nothing — visible, but only to someone who knows the universe.',
    roles: {
      'src/lib/ai/worldGenerator.ts': 'generate',
      'src/lib/game/campaignCreation.ts': 'persist',
      'src/lib/lore/reseedWorld.ts': 'deliver',
      'src/lib/ai/worldIdentity.ts': 'generate',
      'src/lib/game/worldIdentity.ts': 'backfill',
      'src/lib/game/worldExtrasBackfill.ts': 'deliver',
      'src/lib/game/worldUpdate/run.ts': 'deliver',
      'src/lib/game/worldUpdate/missing.ts': 'consume',
      'src/lib/game/resolution.ts': 'consume',
      'src/lib/game/advancement.ts': 'consume',
      'src/lib/game/characterCreation.ts': 'consume',
      // Writing another origin card in place of a taken one.
      'src/lib/game/takenCards.ts': 'consume',
      'src/lib/ai/originCard.ts': 'consume',
      'src/lib/game/world-state-tracker.ts': 'consume',
      'src/lib/ai/worldSummary.ts': 'deliver',
      'src/lib/ai/worldSummaryMappers.ts': 'consume',
      'src/app/api/campaigns/[id]/characters/[characterId]/route.ts': 'deliver',
      'src/components/character/CharacterSnapshotModal.tsx': 'consume',
      'src/app/campaigns/[id]/page.tsx': 'deliver',
      'src/app/help/[mechanicId]/page.tsx': 'consume',
      'src/components/character/CharacterSheetDisplay.tsx': 'consume',
      'src/lib/game/characterSheet.ts': 'consume',
      'src/components/forms/EnhancedCreateCharacterForm.tsx': 'consume',
      'src/lib/ai/moveFlavor.ts': 'consume',
      'src/lib/ai/worldExtras.ts': 'consume',
      'src/lib/tutorial/content/labels.ts': 'consume',
      // The fallback itself. The `why` above has always said a null
      // degrades "to generic labels"; until this file existed that was
      // aspirational — the creation form fell back to the engine's own
      // keys and their source-system glosses, which is not a generic
      // label but the one vocabulary player-facing copy may not use.
      'src/lib/game/statLabels.ts': 'consume',
      'src/lib/game/conditionWords.ts': 'consume',
      'src/components/character/ConditionList.tsx': 'consume',
      // #490: publishing reads the column into a world snapshot, and
      // forking replays that snapshot through campaignCreation's own
      // persist step above — so the chain continues rather than ending
      // here.
      'src/app/api/campaigns/[id]/publish/route.ts': 'deliver',
      'src/lib/worlds/worldSnapshot.ts': 'consume',
    },
  },
  {
    fact: 'Campaign.worldRules',
    symbol: 'worldRules',
    why:
      'Null means every semantic invariant runs unconditionally, exactly as before the column ' +
      'existed — safe, but a campaign that should have had tailored rules silently does not.',
    roles: {
      'src/lib/ai/worldRulesGenerator.ts': 'generate',
      'src/lib/game/campaignCreation.ts': 'persist',
      'src/lib/lore/reseedWorld.ts': 'backfill',
      'src/lib/game/worldUpdate/run.ts': 'backfill',
      'src/lib/game/worldUpdate/missing.ts': 'consume',
      'src/lib/game/integrity/worldRules.ts': 'consume',
      'src/lib/game/integrity/checks/factionLeadership.ts': 'consume',
      'src/lib/game/integrity/snapshot.ts': 'consume',
      'src/lib/game/integrity/types.ts': 'consume',
      // #490: publishing reads the column into a world snapshot, and
      // forking replays that snapshot through campaignCreation's own
      // persist step above — so the chain continues rather than ending
      // here.
      'src/app/api/campaigns/[id]/publish/route.ts': 'deliver',
      'src/lib/worlds/worldSnapshot.ts': 'consume',
    },
    // The `deliver` waiver here is gone as of #490, and the staleness check
    // is what said so. It read: "no payload boundary to cross — the
    // integrity engine reads this from the campaign row in the same
    // process." True until publishing started putting the column into a
    // world snapshot, which is exactly such a boundary, and one that
    // crosses into other people's campaigns.
  },
  {
    fact: 'Campaign.calendarConfig',
    symbol: 'calendarConfig',
    why:
      'Null leaves every date rendering on the generic fallback calendar, which reads as a ' +
      'plain style choice rather than as a missing feature.',
    roles: {
      'src/lib/game/campaignCreation.ts': 'persist',
      'src/lib/game/calendarBackfill.ts': 'backfill',
      'src/lib/ai/worldSummary.ts': 'deliver',
      'src/app/api/campaigns/[id]/logs/calendar/route.ts': 'deliver',
      'src/app/api/campaigns/[id]/clocks/[clockId]/reasoning/route.ts': 'deliver',
      // The day a promise is due.
      'src/app/api/campaigns/[id]/characters/[characterId]/route.ts': 'deliver',
      // The campaign route derives the in-game date from the hours rather
      // than serving the stored string, so it reads the calendar on every
      // fetch — the one boundary the story view, the lobby and the sidebar
      // all come through.
      'src/app/api/campaigns/[id]/route.ts': 'deliver',
      'src/lib/game/calendar.ts': 'consume',
      'src/lib/game/tellTurn.ts': 'consume',
      'src/lib/game/worldTick.ts': 'consume',
      'src/lib/game/tick/clockTick.ts': 'consume',
      'src/lib/game/tick/seasonTick.ts': 'consume',
      // The season somebody is working through between scenes.
      'src/lib/downtime/surroundings.ts': 'consume',
      // #490: publishing reads the column into a world snapshot, and
      // forking replays that snapshot through campaignCreation's own
      // persist step above — so the chain continues rather than ending
      // here.
      'src/app/api/campaigns/[id]/publish/route.ts': 'deliver',
      'src/lib/worlds/worldSnapshot.ts': 'consume',
      // Season and date on the overview, from the same campaign GET.
      'src/app/campaigns/[id]/page.tsx': 'consume',
    },
    waived: {
      generate:
        'Built deterministically in campaignCreation from the universe descriptor rather than ' +
        'by a named generator module, so no file references the column while producing it.',
    },
  },
]

/** Roles every flow must fill unless it waives them with a reason. */
export const REQUIRED_ROLES: FlowRole[] = ['generate', 'persist', 'backfill', 'deliver', 'consume']

export interface FlowViolation {
  fact: string
  problem: string
}

/**
 * Roles that are neither filled nor waived.
 *
 * A missing `persist` is the advancementTrack bug. A missing `backfill` means
 * every existing row is locked out forever. A missing `deliver` means a
 * consumer that renders nothing while looking healthy.
 */
export function findMissingRoles(flows: DataFlow[] = GENERATED_COLUMN_FLOWS): FlowViolation[] {
  const out: FlowViolation[] = []
  for (const flow of flows) {
    const filled = new Set(Object.values(flow.roles).map(roleOf))
    for (const role of REQUIRED_ROLES) {
      if (filled.has(role)) continue
      if (flow.waived?.[role]) continue
      out.push({
        fact: flow.fact,
        problem: `no file fills the "${role}" role, and it is not waived with a reason`,
      })
    }
  }
  return out
}

/** Waivers for a role that is in fact filled — the exception has gone stale. */
export function findStaleWaivers(flows: DataFlow[] = GENERATED_COLUMN_FLOWS): FlowViolation[] {
  const out: FlowViolation[] = []
  for (const flow of flows) {
    const filled = new Set(Object.values(flow.roles).map(roleOf))
    for (const role of Object.keys(flow.waived || {}) as FlowRole[]) {
      if (filled.has(role)) {
        out.push({ fact: flow.fact, problem: `waives "${role}" but a file now fills it` })
      }
    }
  }
  return out
}
