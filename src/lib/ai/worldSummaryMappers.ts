// src/lib/ai/worldSummaryMappers.ts
// Shared entity -> world_summary field mapping, used by both world-summary
// builders in worldState.ts (buildOptimizedWorldSummary and
// buildWorldSummaryForAI). Those two builders differ in how they FETCH and
// FILTER entities (one applies location/threat relevance filtering and a
// compressed timeline, the other doesn't), but once each has its own
// candidate list, the actual shape handed to the AI was identical,
// independently duplicated in both places. This file is that shared shape.
//
// Deliberately does NOT own the differences between the two builders:
// quests are capped in one builder and not the other (an existing,
// intentional-or-not asymmetry this refactor preserves rather than
// "fixing"), and recent_timeline_events comes from two genuinely different
// sources (a compressed digest vs. a raw recent-events fetch) — neither of
// those is duplicated logic, so neither lives here.

import type { Clock, Faction, Location, NPC, Prisma, Quest } from '@prisma/client'
import { LAWS } from '@/lib/game/laws'
import { dataOf } from '@/lib/game/characterData'
import { courtForPrompt, RULE_FOR_PROMPT } from './factionRuleForPrompt'
import { describeFeelings } from '@/lib/game/regard'
import { capForPrompt } from './contextManager'
import { describeArmies, WAR_ARMIES_FOR_PROMPT } from './armiesForPrompt'
import type { PlacesForPrompt } from './placesForPrompt'
import { describeStat, describeThreatLevel, describeWarMomentum } from './qualitativeStats'
import { summarizeCapabilities } from '@/lib/game/capabilities'
import { parseKnowledgeState } from '@/lib/game/knowledge'
import { simTurn, turnsElapsed, type SimTurn } from '@/lib/game/turnClock'
import { inventoryValue, describeWealth } from '@/lib/game/itemValue'
import { summarizeDebts } from '@/lib/game/debts'
import { NPC_PLEDGE_SELECT, promisedForPrompt } from '@/lib/game/npcPledges'
import { describePledges, PLEDGE_SELECT } from '@/lib/game/pledges'
import type { PledgeNews } from '@/lib/game/pledgeNews'
import { summarizeStandings } from '@/lib/game/standing'
import { npcTies, type TieEntry } from '@/lib/game/tieGraph'
import type { GroupedWitness } from '@/lib/game/eventWitness'
import { nameStats } from '@/lib/game/statLabels'

// Depth-hardening #37 (see README): hard per-category caps on the live
// world-state payload, applied via capForPrompt — a backstop against
// unbounded prompt/token growth in a maximally active long campaign. Under
// each cap, nothing changes; only an excess triggers priority-ordered
// trimming.
export const MAX_NPCS_IN_PROMPT = 15
export const MAX_FACTIONS_IN_PROMPT = 10
export const MAX_LOCATIONS_IN_PROMPT = 12
export const MAX_CLOCKS_IN_PROMPT = 10
export const MAX_QUESTS_IN_PROMPT = 8

/** What the summary reads of a character, besides their own row. */
export const CHARACTER_FOR_PROMPT = {
  user: { select: { email: true } },
  // Knowledge-relative sheet: what each character knows exists / can do. The
  // prompt gates narration on this per character.
  capabilities: { include: { capability: true } },
  // Open favors are leverage the narrator can play with. Bounded, latest
  // first: a debt-heavy campaign once grew the prompt without limit (#221).
  debts: { where: { status: 'OUTSTANDING' }, orderBy: { createdAt: 'desc' }, take: 20 },
  pledges: { where: { status: { in: ['OPEN', 'BROKEN', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, take: 40, select: PLEDGE_SELECT },
  promisedTo: { where: { status: { in: ['OPEN', 'BROKEN'] } }, orderBy: { createdAt: 'desc' }, take: 20, select: NPC_PLEDGE_SELECT },
  factionStandings: { include: { faction: { select: { name: true, isActive: true, isDiscovered: true } } } },
} satisfies Prisma.CharacterInclude
type CharacterForPrompt = Prisma.CharacterGetPayload<{ include: typeof CHARACTER_FOR_PROMPT }>

export const WAR_FOR_PROMPT = {
  participants: { include: { faction: { select: { id: true, isDiscovered: true } } } },
  armies: WAR_ARMIES_FOR_PROMPT,
} satisfies Prisma.WarInclude
type WarForPrompt = Prisma.WarGetPayload<{ include: typeof WAR_FOR_PROMPT }>

type FactionForPrompt = Prisma.FactionGetPayload<{ include: typeof RULE_FOR_PROMPT }>

/**
 * Phase 9 NPC society: resolve an NPC's tie edges into AI-facing lines, naming
 * only OTHER discovered NPCs — fog of war applies to social ties exactly
 * like every other NPC-facing field the prompt builders below already gate.
 */
function describeNpcSocialTies(ties: Record<string, TieEntry>, discoveredNpcNameById: Map<string, string>): string[] {
  const lines: string[] = []
  for (const [otherId, tie] of Object.entries(ties)) {
    const name = discoveredNpcNameById.get(otherId)
    if (!name) continue
    lines.push(`${tie.type === 'ALLY' ? 'ally' : 'rival'}: ${name}`)
  }
  return lines
}

/**
 * PbtA-style GM-facing flavor for a significant NPC (threat archetype,
 * what drives them, custom moves they can trigger) — set by admins/AI at
 * creation but previously never read by anything, so an NPC built as a
 * "grotesque" with real impulses/moves narrated exactly like a blank one.
 * Only returns keys that are actually set, so the vast majority of minor
 * NPCs (which never populate these) don't bloat every prompt with empty
 * arrays/nulls.
 */
function npcFlavorFields(n: { threat: string | null; impulses: string[]; moves: string[] }) {
  const fields: { threat?: string; impulses?: string[]; moves?: string[] } = {}
  if (n.threat) fields.threat = n.threat
  if (n.impulses.length > 0) fields.impulses = n.impulses
  if (n.moves.length > 0) fields.moves = n.moves
  return fields
}

/**
 * Last appended beat of a quest's progress log — the prompt only needs
 * "where this quest currently stands", not its whole history.
 */
function lastProgressBeat(progressLog: string | null): string | null {
  if (!progressLog) return null
  const lines = progressLog.split('\n').map(l => l.trim()).filter(Boolean)
  return lines.length > 0 ? lines[lines.length - 1] : null
}

export function mapCharactersForPrompt(
  characters: CharacterForPrompt[],
  witnessByCharacterId?: Map<string, GroupedWitness>,
  // Living people the party has met. Anyone else's feelings stay unsaid.
  npcNameById: ReadonlyMap<string, string> = new Map(),
  nowHours = 0,
  pledgeNews?: PledgeNews,
  statLabels?: unknown,
  /** SCENE turn. */
  scene = 0
) {
  return characters.map(c => ({
    id: c.id,
    name: c.name,
    pronouns: c.pronouns,
    description: c.description,
    // Permanent/lasting changes the fiction has already written onto this
    // character (scars, mutations, trauma, growth) — previously written
    // by pc_changes.appearance_changes/personality_changes but never fed
    // back into any prompt, so the narrator that wrote a scar was never
    // told about it again. Read here exactly like description/backstory.
    appearance: c.appearance,
    personality: c.personality,
    // By this world's own names, so the story never uses the engine's.
    stats: nameStats(dataOf(c, 'stats'), statLabels),
    backstory: c.backstory,
    goals: c.goals,
    location: c.currentLocation,
    harm: c.harm,
    conditions: c.conditions,
    moves: c.moves,
    statUsage: c.statUsage,
    perks: c.perks,
    inventory: c.inventory,
    equipment: c.equipment,
    resources: c.resources,
    relationships: dataOf(c, 'relationships'),
    // Keyed by database id above, which nobody reading prose can use.
    feelings: describeFeelings(c.relationships, npcNameById),
    consequences: dataOf(c, 'consequences'),
    // Knowledge-relative sheet: qualitative bands + known-domains only —
    // raw proficiency numbers never reach a prompt (fog of war inward).
    origin_familiarity: c.originFamiliarity,
    homeland: [c.homeland, c.homeWorld && !c.homeland?.toLowerCase().includes(c.homeWorld.toLowerCase()) ? `the world called ${c.homeWorld}` : null].filter(Boolean).join(', ') || undefined,
    capabilities: summarizeCapabilities(c.capabilities),
    // Structured, permanent declarative knowledge (#173/#174) — distinct
    // from capabilities above (system existence + proficiency). See
    // lib/game/knowledge.ts.
    known_concepts: parseKnowledgeState(c.knownConcepts).concepts,
    // Open favors, both directions — the AI's leverage currency, and now
    // a real roll modifier (see debtModifier in lib/game/debts.ts).
    debts: summarizeDebts(c.debts),
    promises: describePledges(c.pledges, nowHours, pledgeNews),
    promised: promisedForPrompt(c.promisedTo, nowHours, scene),
    // Qualitative carried wealth (#44/#47). A band, never a number, the
    // same discipline capabilities and corruption already follow — it
    // tells the narrator whether these are people who can buy their way
    // out of trouble without handing them a price list.
    carried_wealth: describeWealth(inventoryValue(dataOf(c, 'inventory')?.items || [])),
    // Social position with discovered active factions, qualitatively.
    standings: summarizeStandings(c.factionStandings),
    // Information Latency (#101): this character's OWN knowledge of
    // significant WorldEvents — distinct from known_concepts above, which
    // is AI-declared free-text fact-knowledge with no link back to a real
    // event. WITNESSED (present when it happened) vs. TOLD (heard
    // secondhand, rumor-grade) — see eventWitness.ts. Both default empty
    // when the caller has no witness data to hand (e.g. a builder that
    // hasn't been updated to query it), never undefined.
    witnessed_events: witnessByCharacterId?.get(c.id)?.witnessed ?? [],
    told_events: witnessByCharacterId?.get(c.id)?.told ?? [],
  }))
}

/**
 * Only relevant, discovered NPCs — fog of war: relevance alone isn't
 * enough, the party has to have actually encountered them. `discoveredNpcs`
 * is already capForPrompt'd by the caller (which also logs its length
 * against the uncapped roster), so this is the field shape only.
 */
export function mapNpcsForPrompt(discoveredNpcs: NPC[], discoveredNpcNameById: Map<string, string>, npcWitnessByNpcId?: Map<string, GroupedWitness>, withFeelings?: ReadonlySet<string>) {
  return discoveredNpcs.map(n => ({
    id: n.id,
    name: n.name,
    pronouns: n.pronouns,
    description: n.description,
    goals: n.goals,
    relationship: n.relationship,
    importance: n.importance,
    // Kept in front of the narrator however minor they are.
    ...(withFeelings?.has(n.id) ? { has_history: true } : {}),
    // Cross-reference against the factions array below by id for the
    // faction's name/goal — kept as a bare id here rather than joined, to
    // avoid duplicating faction data into every affiliated NPC.
    factionId: n.factionId,
    factionRole: n.factionRole,
    // Phase 9 NPC society: this NPC's own web of allies/rivals.
    social_ties: describeNpcSocialTies(npcTies(n), discoveredNpcNameById),
    // PbtA GM-facing flavor (threat archetype, drives, custom moves) —
    // only present for NPCs where it's actually set (see npcFlavorFields).
    ...npcFlavorFields(n),
    // Adversarial audit Section 6/7 (#288): npcTick.ts already writes
    // currentPlan/goalProgress every tick for importance>=4 NPCs, but
    // neither reached the live scene prompt — only the admin panel and
    // wiki saw them. Gated on currentPlan being actually set (npcTick's
    // own importance threshold naturally leaves it null for everyone
    // else), same "only when populated" convention as npcFlavorFields.
    ...(n.currentPlan ? { currentPlan: n.currentPlan, goalProgress: n.goalProgress } : {}),
    // #101: this NPC's own TOLD knowledge of significant WorldEvents — no
    // witnessed_events for NPCs (they never get WITNESSED, see
    // EventWitness's schema comment). Defaulted to [] the same way
    // mapCharactersForPrompt defaults told_events, never undefined.
    told_events: npcWitnessByNpcId?.get(n.id)?.told ?? [],
  }))
}

/**
 * Only relevant, discovered factions. Numeric stats are deliberately
 * qualitative here, not exact — the deterministic tick needs the real
 * numbers and reads them straight from Prisma; this prompt is narration
 * only, and an exact "resources: 73" is trivial for the AI to blurt out
 * as something no player could know in-fiction. `discoveredFactions` is
 * already capForPrompt'd by the caller, same reasoning as mapNpcsForPrompt.
 */
export function mapFactionsForPrompt(discoveredFactions: FactionForPrompt[], turn: number) {
  return discoveredFactions.map(f => ({
    id: f.id,
    name: f.name,
    goals: f.goals,
    currentPlan: f.currentPlan,
    threat_level: describeThreatLevel(f.threatLevel),
    resources: describeStat(f.resources),
    influence: describeStat(f.influence),
    // World Sim Phase 6: set only when a player character leads this
    // faction — see the PLAYER-LED FACTIONS prompt instruction.
    leader_character_id: f.leaderCharacterId,
    laws: (f.laws ?? []).map((l) => LAWS[l.kind].label),
    ...(f.leaderCharacterId ? courtForPrompt(f, turn) : {}),
  }))
}

/**
 * capForPrompt: contested locations are the ones actually worth narrating
 * in a crowded world — kept preferentially if there's an excess.
 */
export function mapLocationsForPrompt(locations: Location[], discoveredFactionIds: Set<string>, places: PlacesForPrompt) {
  // Where the party stands always makes the list, then places in trouble.
  const matters = (l: Location) => (places.here.has(l.id) ? 4 : 0) + (l.isContested ? 2 : 0) + (l.conditionScore < 50 ? 1 : 0) - (l.world ? 1 : 0)
  return capForPrompt(locations, MAX_LOCATIONS_IN_PROMPT, matters).map(l => ({
    name: l.name,
    description: l.description || '',
    type: l.locationType || 'unknown',
    ground: places.ground.get(l.id) || undefined,
    state: places.state.get(l.id) || undefined,
    known_to: places.knownTo.get(l.id),
    party_is_here: places.here.has(l.id) || undefined,
    law: places.law.get(l.id),
    prices: places.prices.get(l.id),
    // World Sim Phase 1: persistent weather, ticked independently of the
    // player. Reference this in narration instead of inventing weather.
    weather: l.weather,
    weather_severity: l.weatherSeverity,
    // World Sim Phase 4: cross-reference owner_faction_id against the
    // factions array for the controlling faction's name — narrate control
    // and contested status from this, don't invent your own map.
    // Fog of war: null if the owner isn't discovered — territory doesn't
    // reveal a faction's existence just because it's mapped.
    owner_faction_id: l.ownerFactionId && discoveredFactionIds.has(l.ownerFactionId) ? l.ownerFactionId : null,
    is_contested: l.isContested
  }))
}

/**
 * capForPrompt: clocks closest to firing are the most narratively urgent —
 * kept preferentially if there's an excess.
 */
export function mapClocksForPrompt(clocks: Clock[]) {
  return capForPrompt(clocks, MAX_CLOCKS_IN_PROMPT, cl => cl.maxTicks > 0 ? cl.currentTicks / cl.maxTicks : 0).map(cl => ({
    id: cl.id,
    name: cl.name,
    current_ticks: cl.currentTicks,
    max_ticks: cl.maxTicks,
    description: cl.description || '',
    consequence: cl.consequence || ''
  }))
}

/**
 * Quest item shape only — deliberately NOT capping here. The two builders
 * disagree on whether quests get capForPrompt'd before reaching this
 * (buildWorldSummaryForAI does, buildOptimizedWorldSummary doesn't); that
 * asymmetry predates this refactor and is preserved by leaving the capping
 * decision to each call site rather than baking one choice in here.
 */
export function mapQuestsForPrompt(quests: Quest[]) {
  return quests.map(q => ({
    name: q.name,
    description: q.description,
    objective: q.objective,
    given_by: q.givenBy,
    recent_progress: lastProgressBeat(q.progressLog),
    ...(q.status === 'OFFERED' ? { offered: q.reward as string } : {}),
  }))
}

/**
 * World Sim Phase 5: sustained conflicts — only ones where both sides are
 * discovered; the party can't hear about a war between two factions
 * they've never encountered. Coalitions: ally counts only include
 * discovered factions, same fog-of-war rule as everything else here — a
 * hidden faction joining a known war doesn't get outed by it.
 */
export function mapWarsForPrompt(
  activeWars: WarForPrompt[],
  allFactions: Pick<Faction, 'id' | 'name'>[],
  discoveredFactionIds: Set<string>,
  // #437: the SIMULATION turn. War.startedTurn is stamped by warTick on the
  // sim clock (`startedTurn: ctx.turnNumber`), and this used to subtract it
  // from the SCENE counter — so any campaign that had ticked more than it
  // had been played told the AI GM a war had been running for a negative
  // number of turns. turnsElapsed's signature is what now stops that:
  // both arguments have to be on the same clock.
  simulationTurn: SimTurn,
  /** How each war began, by war id (game/warOrigins.ts). */
  origins: Map<string, string> = new Map()
) {
  return activeWars
    .filter(w => discoveredFactionIds.has(w.attackerFactionId) && discoveredFactionIds.has(w.defenderFactionId))
    .map(w => {
      const discoveredParticipants = w.participants.filter((p) => p.faction.isDiscovered)
      const attackerAllies = discoveredParticipants.filter((p) => p.side === 'ATTACKER' && p.factionId !== w.attackerFactionId).length
      const defenderAllies = discoveredParticipants.filter((p) => p.side === 'DEFENDER' && p.factionId !== w.defenderFactionId).length
      return {
        name: w.name,
        attacker: allFactions.find(f => f.id === w.attackerFactionId)?.name || 'Unknown',
        defender: allFactions.find(f => f.id === w.defenderFactionId)?.name || 'Unknown',
        attacker_allies: attackerAllies,
        defender_allies: defenderAllies,
        momentum: describeWarMomentum(w.momentum),
        turns_elapsed: turnsElapsed(simulationTurn, simTurn(w.startedTurn)),
        armies: describeArmies(w.armies ?? []),
        ...(w.peaceOfferedById && !w.peaceRefused
          ? { peace_offer: `${allFactions.find(f => f.id === w.peaceOfferedById)?.name || 'One side'} has offered peace and is waiting for an answer` }
          : {}),
        ...(origins.has(w.id) ? { how_it_began: origins.get(w.id) } : {})
      }
    })
}
