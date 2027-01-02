// src/lib/ai/schema.ts
// Zod schemas for strict AI output validation (Phase 15.1)

import { FactionLawKind } from '@prisma/client'
import { z } from 'zod'

// Length ceilings for AI-reported free text (#81).
//
// These fields are applied verbatim to durable state and then read back
// into the prompt, so an unbounded string is both a storage and a
// per-call token cost — and unlike the numeric fields, none of them had
// any ceiling at all. Set generously: normal output is nowhere near
// these, so a rejection here means the response was genuinely
// pathological, not merely wordy. clampPromptStrings (#67) bounds what
// reaches the prompt; this bounds what reaches the DB in the first place.
const SHORT_TEXT = 300   // names, single values, one-line labels
const MEDIUM_TEXT = 1000 // a sentence or two of description
const LONG_TEXT = 2000   // multi-sentence notes and plans

/**
 * Phase 15.1: Strict Output Schema
 * Define comprehensive Zod schemas for all AI GM responses
 */


// ---------------------------------------------------------------------------
// #384: bound the STEP, not just the result
// ---------------------------------------------------------------------------
//
// The codebase already contains the right pattern, twice, and says why:
// corruption_change.marks is +1 per scene with a hard max, standing_changes
// is ±1 per scene with bounds ±3, and medical_attention/rest_quality let
// the AI pick from a CLOSED SET while code chooses the magnitude. The
// audit calls those exemplary, and they are.
//
// The fields below were the ones where the AI supplies a NUMBER and the
// clamp was placed on the stored value instead of the increment. Clamping
// the result bounds the state but not the rate — which is the property
// that matters, because these arrive inside unbounded arrays and one scene
// may contain many entries.
//
// These are backstops against a hallucinated or injected magnitude, not
// design ceilings: each is far larger than any value real play produces.
export const MAX_RELATIONSHIP_DELTA_PER_ENTRY = 25
export const MAX_CLOCK_DELTA_PER_ENTRY = 4
export const MAX_ITEM_QUANTITY_DELTA_PER_ENTRY = 100
export const MAX_STAT_INCREASE_DELTA_PER_ENTRY = 1
// #445 (F-14): deliberately far above applyStandingChanges' own ±1 clamp —
// see StandingChangeSchema for why a schema bound must not restate an
// applier clamp it would turn into a dropped entry.
export const MAX_STANDING_DELTA_PER_ENTRY = 25
// Mirrors economy.ts's MAX_GOLD_DELTA_MAGNITUDE. Not imported from there:
// schema.ts is the AI trust boundary and lib/game is the applier layer, and
// this file deliberately owns no runtime dependency on the appliers it
// guards. goldBoundMatchesEconomy in schema.bounds.test.ts asserts the two
// stay equal, which is the part that actually needs to be true.
export const MAX_GOLD_AMOUNT_PER_ENTRY = 100_000
// applyCorruptionMarks takes at most +1 per scene and ignores anything
// negative, so this is a finiteness backstop rather than a second copy of
// that rule — signed for the same reason StandingChangeSchema's is: a
// negative here is a harmless no-op today, and corruption_change sits
// INSIDE a pc_changes entry, so dropping it would cost that character's
// harm and conditions too.
export const MAX_CORRUPTION_MARKS_PER_ENTRY = 5

/**
 * A bounded integer delta. An out-of-range magnitude fails THIS ENTRY.
 *
 * #445: this comment used to describe a `.catch()` clamp, which the code
 * has never had — it reasoned that failing would "drop every OTHER change
 * in the same batch", and that was true of the validation ladder as it
 * stood when the comment was written. It is not true now:
 * salvageWorldUpdates (validation.ts) re-parses a failed section
 * entry-by-entry and keeps the ones that stand on their own, so a single
 * out-of-range number costs exactly itself.
 *
 * Given that, dropping is the better behaviour and the comment was
 * describing the worse one. A hallucinated or injected 1e9 is not a
 * request for 100; silently clamping it to the bound would hand the AI the
 * maximum every time it overreaches, which makes the ceiling the default
 * rather than the backstop.
 */
const boundedDelta = (max: number) => z.number().int().min(-max).max(max)

/**
 * A bounded non-negative integer AMOUNT — a quantity or a payout, not a
 * step. Same drop-the-entry semantics as boundedDelta above.
 */
const boundedAmount = (max: number) => z.number().int().min(0).max(max)

// Relationship change schema
export const RelationshipChangeSchema = z.object({
  entity_id: z.string(),
  entity_name: z.string(),
  // #384: these feed relationshipModifier (±2 on the roll) and were
  // bounded only by the absolute ±100 on the stored value — no per-scene
  // or per-entry step limit at all.
  trust_delta: boundedDelta(MAX_RELATIONSHIP_DELTA_PER_ENTRY).optional(),
  tension_delta: boundedDelta(MAX_RELATIONSHIP_DELTA_PER_ENTRY).optional(),
  respect_delta: boundedDelta(MAX_RELATIONSHIP_DELTA_PER_ENTRY).optional(),
  fear_delta: boundedDelta(MAX_RELATIONSHIP_DELTA_PER_ENTRY).optional(),
  reason: z.string()
})

// Consequence schemas.
//
// 'debt' is accepted here but is NOT a consequence (#69). A freeform
// consequences.debts string array used to sit alongside the real,
// mechanically-live Debt model — same concept in two unsynced
// representations, with only one carrying direction/counterparty/status or
// reaching the prompt later as leverage.
//
// It was removed from this enum, and that removal had a cost: a narrator
// that reaches for the consequence channel to report a debt — which they
// do, it's the obvious place — had the entry rejected at the schema
// boundary and the fiction was simply lost. So the type is back as an
// ALIAS: applyPCChanges routes a 'debt' entry into applyDebtChanges and it
// becomes a real Debt row. One model, two ways in; no shadow copy.
//
// counterparty_name is what a Debt actually needs and a consequence
// doesn't carry. Without it there is no debt to write, so the entry is
// logged and dropped rather than turned into a string nothing can act on.
// direction defaults to owed_by_character — the overwhelmingly common
// case, and the one a bare "they owe someone now" means.
export const ConsequenceAddSchema = z.object({
  type: z.enum(['promise', 'debt', 'enemy', 'longTermThreat']),
  description: z.string(),
  // For 'debt' (required) and 'promise' (who it was made to).
  counterparty_name: z.string().max(SHORT_TEXT).optional(),
  counterparty_type: z.enum(['npc', 'faction']).optional(),
  direction: z.enum(['owed_by_character', 'owed_to_character']).optional()
})

// Condition schema
export const ConditionSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  category: z.enum(['Physical', 'Emotional', 'Special']),
  description: z.string(),
  mechanicalEffect: z.string().optional(),
  // Flat, universal roll modifier actually applied by computeMechanics
  // (see conditionPenalty in resolution.ts). Only set this for conditions
  // whose real effect is genuinely undirected — a bidirectional or
  // situational condition (e.g. "+1 combat/-2 social") should leave this
  // unset rather than force an inaccurate flat number.
  rollModifier: z.number().int().min(-2).max(2).optional(),
  // Harm this condition deals at the start of every scene (#88). Set it
  // for anything that describes ongoing damage — the engine applies it, so
  // "1 harm per turn" stops being a sentence nothing executes. Capped at 3
  // per condition; the engine also refuses to carry anyone past Impaired
  // this way, so a condition can never kill between scenes.
  harmPerScene: z.number().int().min(0).max(3).optional(),
  // Per-stat modifiers, for a condition whose effect helps at some things
  // and hurts at others ("+1 to combat, -2 to social"). rollModifier can
  // only say one undirected number, so use this instead of forcing a
  // number that would be wrong half the time.
  statModifiers: z.object({
    cool: z.number().int().min(-2).max(2).optional(),
    hard: z.number().int().min(-2).max(2).optional(),
    hot: z.number().int().min(-2).max(2).optional(),
    sharp: z.number().int().min(-2).max(2).optional(),
    weird: z.number().int().min(-2).max(2).optional()
  }).optional()
})

// A declarative fact this character has now confirmed — distinct from the
// capability tree (glimpse/unlock, which is about a SYSTEM's existence and
// this character's proficiency in it) and from conditions (temporary
// present-tense state). This is permanent knowledge: "the character knows
// X," not "X happened." See #173/#174 — RAG retrieval alone couldn't
// answer "does my character know this?" reliably; this is the structured
// answer memory retrieval now only supports rather than stands in for.
export const KnowledgeAddSchema = z.object({
  // A stable, slug-like identifier so the SAME fact reported again in
  // different words collapses into one entry instead of accumulating
  // near-duplicates — e.g. "baron_is_corrupt". Lowercase,
  // words separated by underscores; the engine does not enforce the exact
  // format, but a consistent key is what makes re-reporting the same fact
  // safe rather than additive.
  key: z.string().max(SHORT_TEXT),
  // The human-readable fact, shown on the character sheet.
  label: z.string().max(SHORT_TEXT),
  // Where/how this was learned — an NPC's name, a document, an event.
  // Optional flavor, not enforced.
  source: z.string().max(SHORT_TEXT).optional()
})

// Equipment change schema
export const EquipmentChangeSchema = z.object({
  action: z.enum(['add', 'remove', 'replace']),
  value: z.string().max(SHORT_TEXT)
})

// A consumable item's mechanical payoff when used — see
// InventoryItem.effect's doc comment in lib/game/inventory.ts. 'heal' is
// the only kind the engine enforces (via resolveConsumableHeal); 'custom'
// is deliberately flavor-only.
export const InventoryItemEffectSchema = z.object({
  kind: z.enum(['heal', 'custom']),
  amount: z.number().min(0).max(6).optional(), // required for 'heal', ignored for 'custom'
  description: z.string()
})

// Inventory item schema
export const InventoryItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  // #445 (F-14): this was a bare z.number(), which bypassed #384's ±100
  // items_modify bound completely — an items_add (or a reward_grant item)
  // carrying `quantity: 1e9` merged straight into the character sheet, and
  // characters.ts adds an incoming quantity to any existing stack. Bounding
  // the STEP was the whole point of #384, and an add is a step from zero,
  // so it reuses that same constant rather than inventing a second ceiling
  // for the same idea.
  quantity: boundedAmount(MAX_ITEM_QUANTITY_DELTA_PER_ENTRY),
  tags: z.array(z.string()),
  // Structured mechanical identity (depth-hardening #33 — see README): when
  // set, this is the exact armor reduction (0-3) the item grants, used in
  // place of guessing one from the name string — see
  // lib/game/inventory.ts's resolveArmorValue. Optional; most items (and
  // all non-armor items) simply omit it.
  armorValue: z.number().min(0).max(3).optional(),
  // Broad display categorization — purely informational, see
  // lib/game/inventory.ts's doc comment.
  itemType: z.enum(['weapon', 'armor', 'consumable', 'quest', 'currency', 'misc']).optional(),
  // Symmetric to armorValue, for weapons — see resolveDamageBonus.
  damageBonus: z.number().min(0).max(3).optional(),
  effect: InventoryItemEffectSchema.optional(),
  // What the item is WORTH, and how hard it is to come by (#44/#47). Both
  // are read, not decorative: rarity is budgeted per arc so the economy
  // can't be inflated a scene at a time, and value counts toward what a
  // paying faction actually spends. Omit both for something with no worth
  // to speak of. See lib/game/itemValue.ts.
  value: z.number().min(0).max(1_000_000).optional(),
  rarity: z.enum(['common', 'uncommon', 'rare', 'legendary']).optional()
})

// Knowledge-relative capability change schema. The AI signals WHAT the
// fiction did (revealed / unlocked / meaningfully exercised a capability);
// deterministic server math decides what that's worth (see
// lib/game/capabilities.ts).
export const CapabilityChangeSchema = z.object({
  capability_key: z.string(),
  change: z.enum(['glimpse', 'unlock', 'progress']),
  is_new: z.boolean().optional(), // registers a brand-new capability node
  name: z.string().optional(), // display name when is_new
  domain: z.string().optional(), // grouping when is_new (e.g. "Spellcraft")
  framed_label: z.string().optional(), // the character's own vocabulary for it
  hint: z.string().optional(), // what a "???" sheet entry teases
  reason: z.string()
})

// Urban Shadows Debt economy: one owed favor between this PC and an
// NPC/faction, incurred or resolved by the fiction (see lib/game/debts.ts).
export const DebtChangeSchema = z.object({
  counterparty_name: z.string(),
  counterparty_type: z.enum(['npc', 'faction']),
  direction: z.enum(['owed_by_character', 'owed_to_character']),
  action: z.enum(['incur', 'call', 'resolve']),
  description: z.string(), // incur: what the favor was; call: what they want for it; resolve: how it ended
  outcome: z.enum(['honored', 'refused', 'forgiven']).optional(),
  reason: z.string()
})

// A promise this character made, or the end of one (lib/game/pledges.ts).
export const PromiseChangeSchema = z.object({
  action: z.enum(['make', 'keep', 'break', 'release', 'extend', 'fail']),
  // Who made it, when it was made TO this character (lib/game/npcPledges.ts).
  by: z.string().max(SHORT_TEXT).optional(),
  to: z.string().max(SHORT_TEXT).optional(),
  description: z.string(),
  weight: z.enum(['casual', 'given', 'sworn']).optional(),
  due_in_days: z.number().min(0).max(3650).optional(),
  needs_alive: z.string().max(SHORT_TEXT).optional(),
  about: z.array(z.string().max(SHORT_TEXT)).optional(),
  outcome: z.string().optional(),
  at_fault: z.boolean().optional(),
  they_know: z.boolean().optional()
})

// Urban Shadows faction standing: a social-position shift with a real
// simulated faction, earned by this scene (see lib/game/standing.ts —
// server clamps to ±1 per scene, bounds ±3).
export const StandingChangeSchema = z.object({
  faction_name: z.string(),
  // #445 (F-14): applyStandingChanges clamps this to ±MAX_SHIFT_PER_SCENE
  // (1) and checks Number.isFinite, so the applier was never actually at
  // risk — but the bound lived only there, which is the shared-invariant-
  // with-voluntary-adoption shape this audit keeps finding. Bounded
  // generously rather than at the applier's own ±1 ON PURPOSE: a schema
  // bound DROPS the entry, and the AI plausibly reports ±2 for a big
  // moment, which today clamps to ±1 and applies. Tightening to ±1 here
  // would silently lose standing changes that currently land. This is a
  // backstop against an absurd magnitude, not a second copy of the rule.
  delta: boundedDelta(MAX_STANDING_DELTA_PER_ENTRY),
  reason: z.string()
})

// PC changes schema
export const PCChangesSchema = z.object({
  character_name_or_id: z.string(),
  changes: z.object({
    harm_damage: z.number().min(0).max(6).optional(),
    harm_healing: z.number().min(0).max(6).optional(),
    conditions_add: z.array(ConditionSchema).optional(),
    conditions_remove: z.array(z.string()).optional(),
    // Structured, permanent knowledge — see KnowledgeAddSchema. Report a
    // fact here the exchange the character actually confirms/learns it
    // (an NPC tells them, they read it, they witness it directly) — not
    // for things they merely overheard secondhand or haven't verified.
    // knowledge_remove is rare: only for a fact that turns out to have
    // been wrong and is now corrected in the fiction, by key.
    knowledge_add: z.array(KnowledgeAddSchema).optional(),
    knowledge_remove: z.array(z.string()).optional(),
    location: z.string().optional(),
    relationship_changes: z.array(RelationshipChangeSchema).optional(),
    consequences_add: z.array(ConsequenceAddSchema).optional(),
    consequences_remove: z.array(z.string()).optional(),
    // A rung from the campaign's declared rank ladder, by key or label.
    // Validated against the track before it is stored (resolveTierKey) — an
    // undeclared rung is dropped, because storing an unknown key renders as
    // "not yet ranked" forever and silently undoes the promotion the fiction
    // just narrated.
    advancement_tier: z.string().max(40).optional(),
    appearance_changes: z.object({
      description: z.string().max(MEDIUM_TEXT),
      append: z.boolean().optional()
    }).optional(),
    personality_changes: z.object({
      description: z.string().max(MEDIUM_TEXT),
      append: z.boolean().optional()
    }).optional(),
    equipment_changes: z.object({
      weapon: EquipmentChangeSchema.optional(),
      armor: EquipmentChangeSchema.optional(),
      misc: EquipmentChangeSchema.optional()
    }).optional(),
    inventory_changes: z.object({
      items_add: z.array(InventoryItemSchema).optional(),
      items_remove: z.array(z.string()).optional(),
      // Used up, and on whom. Settled by itemsUsed.ts before anything else.
      items_used: z.array(z.object({
        item: z.string(),
        quantity: z.number().min(1).max(MAX_ITEM_QUANTITY_DELTA_PER_ENTRY).optional(),
        on: z.string().optional(),
      })).optional(),
      items_modify: z.array(z.object({
        id: z.string(),
        // #384: this one had NO clamp anywhere — characters.ts applied
        // `item.quantity += delta` directly.
        quantity_delta: boundedDelta(MAX_ITEM_QUANTITY_DELTA_PER_ENTRY)
      })).optional()
    }).optional(),
    // contacts_add/remove is real, lightweight flavor — displayed on the
    // character sheet (CharacterSheetDisplay.tsx). There used to also be a
    // reputation_changes field here, a per-faction number that shadowed
    // the real, roll-feeding FactionStanding system (standing_changes
    // below) and was read by nothing — removed rather than fixed, since
    // standing_changes already is the mechanically-real version of the
    // same idea.
    resource_changes: z.object({
      // #445 (F-14): clampGoldDelta already bounds this in the applier;
      // the schema said nothing, so a 1e9 reached that clamp and became a
      // full 100,000-gold grant. Dropping the entry instead means an
      // overreach costs the AI the change rather than paying it the
      // ceiling.
      gold_delta: boundedDelta(MAX_GOLD_AMOUNT_PER_ENTRY).optional(),
      contacts_add: z.array(z.string()).optional(),
      contacts_remove: z.array(z.string()).optional()
    }).optional(),
    // Only meaningful once a character is Taken Out (harm 6) — see the
    // dying-state note in the prompt. Someone treating their wounds.
    medical_attention: z.object({
      skill: z.enum(['basic', 'trained', 'expert']),
      has_supplies: z.boolean()
    }).optional(),
    // A stretch of genuine rest the fiction gave them, graded by the
    // shelter they had. Same reasoning as medical_attention: the engine
    // decides what a night's sleep is worth rather than the AI guessing a
    // harm_healing number. Not a player-facing button — there is no rest
    // action, only rest that happens in the story.
    rest_quality: z.enum(['poor', 'adequate', 'excellent']).optional(),
    // A character's deliberate choice to die for something that matters.
    // Player-driven, not something to impose unprompted.
    heroic_sacrifice: z.object({
      circumstances: z.string(),
      effect: z.string()
    }).optional(),
    // Knowledge-relative sheet updates: what the fiction revealed,
    // unlocked, or exercised for this character this scene.
    capability_changes: z.array(CapabilityChangeSchema).optional(),
    // Debt economy: favors incurred or settled this scene.
    debt_changes: z.array(DebtChangeSchema).optional(),
    // Promises made, kept or broken this scene.
    promise_changes: z.array(PromiseChangeSchema).optional(),
    // Faction standing shifts earned this scene.
    standing_changes: z.array(StandingChangeSchema).optional(),
    // Corruption mark drawn from this campaign's corruption theme —
    // ignored entirely in campaigns without one (see lib/game/corruption.ts).
    corruption_change: z.object({
      // #445 (F-14): see MAX_CORRUPTION_MARKS_PER_ENTRY.
      marks: boundedDelta(MAX_CORRUPTION_MARKS_PER_ENTRY),
      reason: z.string()
    }).optional()
  })
})

// Timeline event schema
export const TimelineEventSchema = z.object({
  title: z.string(),
  summary_public: z.string(),
  summary_gm: z.string(),
  is_offscreen: z.boolean(),
  visibility: z.enum(['PUBLIC', 'GM_ONLY', 'MIXED'])
})

// Clock change schema
export const ClockChangeSchema = z.object({
  clock_name_or_id: z.string(),
  // #384: clocks.ts clamps the RESULT to [0, maxTicks], which bounds the
  // state and not the rate — one entry could drive any clock from empty to
  // full in a single scene, firing whatever it was counting down to.
  // Clocks are meant to fill over several beats; four is already a large
  // move on a typical 6- or 8-segment clock.
  delta: boundedDelta(MAX_CLOCK_DELTA_PER_ENTRY)
})

// NPC changes schema
const NpcChangeFieldsSchema = z.object({
    description: z.string().max(MEDIUM_TEXT).optional(), // Short description for new NPCs
    notes_append: z.string().max(LONG_TEXT).optional(),
    // How they speak (lib/game/voices.ts). Kept once set.
    voice: z.string().max(MEDIUM_TEXT).optional(),
    // New or updated long-term goal. Set this for a new NPC's starting goal,
    // or to give an existing major NPC a fresh direction after their
    // previous goal completed (see the "goalCompleted" world event).
    goals: z.string().optional(),
    // Minimal harm tracking (see NPC.harm in schema.prisma) — mirrors
    // pc_changes.harm_damage, applied via the same applyHarm(). This is
    // the only place a PC's weapon damageBonus has an honest target: an
    // NPC has no equivalent of a defender's armor, so there's no
    // reduction side to this, only the attacker's bonus.
    harm_damage: z.number().min(0).max(6).optional(),
    // Optional: names the PC whose action dealt this damage, so their
    // equipped weapon's damage bonus (lib/game/inventory.ts's
    // resolveDamageBonus) applies. Omitted just means no weapon bonus —
    // never a broken update.
    harm_damage_dealt_by: z.string().max(SHORT_TEXT).optional(),
    // NPC harm was previously a one-way ratchet: damage landed and there
    // was no path back down at all, so a wounded-but-living NPC could only
    // ever get worse. PCs get five recovery branches; NPCs now get this
    // one. Deliberately simple — no conditions, death saves, or
    // stabilize/capture outcomes — matching how NPC.harm is a thinner
    // model than Character.harm by design (see schema.prisma).
    harm_healing: z.number().min(0).max(6).optional(),
    // Corruption gate (#83). min = only the marked may pass; max = the
    // marked are turned away. Both omitted (the default) means ungated.
    // Bounded 0-5 to match the corruption track.
    min_corruption: z.number().int().min(0).max(5).optional(),
    max_corruption: z.number().int().min(0).max(5).optional(),
    // Who this NPC works for or is sworn to from now on: a faction's name,
    // or "NONE" when they walk out. See applyNpcAllegiances.
    serves_faction: z.string().max(SHORT_TEXT).optional()
})

export const NPCChangesSchema = z.object({
  npc_name_or_id: z.string(),
  is_new: z.boolean().optional(), // true when introducing a brand-new NPC mid-scene
  changes: NpcChangeFieldsSchema
})

// #385: the OFFSCREEN variant — the world turn's own NPC updates.
//
// pc_changes is correctly absent from WorldTurnUpdatesSchema entirely, so
// the background simulation cannot touch player characters. That narrowing
// was done by DOMAIN (PCs excluded) rather than by CAPABILITY (irreversible
// transitions excluded), and NPC death is the same class of irreversible
// change — it survived only because it lives inside a domain that was let
// through wholesale.
//
// harm_damage is what sets isAlive = false (worldUpdaters/npcs.ts), and on
// this path it fires with no player present, no witness rows, and nothing
// in any player-facing surface to show it happened. Healing stays: nothing
// irreversible about an NPC recovering offscreen.
//
// If an offscreen death is wanted narratively, it needs to be a proposal
// that a live scene or an admin action confirms — not a field the
// background narrator can set.
export const OffscreenNPCChangesSchema = z.object({
  npc_name_or_id: z.string(),
  is_new: z.boolean().optional(),
  changes: NpcChangeFieldsSchema.omit({ harm_damage: true, harm_damage_dealt_by: true, serves_faction: true })
})

// Faction changes schema
export const FactionChangesSchema = z.object({
  faction_name_or_id: z.string(),
  is_new: z.boolean().optional(), // true when introducing a brand-new faction mid-campaign
  changes: z.object({
    description: z.string().optional(), // Short description for new factions
    goals: z.string().optional(),       // Long-term goals for new factions
    current_plan: z.string().max(MEDIUM_TEXT).optional(),
    threat_level: z.enum(['LOW', 'MEDIUM', 'HIGH', 'EXTREME']).optional(),
    gm_notes_append: z.string().max(LONG_TEXT).optional(),
    // World Sim Phase 6: the faction's simulation-tick goal. Only set this
    // when a scene has a player character directing a faction they lead
    // (Faction.leaderCharacterId) — for any other faction the deterministic
    // tick reassesses this automatically, and setting it here would just be
    // overwritten next turn.
    goal: z.enum(['EXPAND', 'DEFEND', 'ENRICH', 'DESTABILIZE_RIVAL', 'CONSOLIDATE']).optional(),
    // Word a player character deliberately put about, true or not. It
    // spreads like any other news and leaders act on it: tick/hearsay.ts.
    rumor_spread: z.enum(['WEAK', 'STRONG']).optional(),
    // How a faction is run (lib/game/rule.ts). Laws and answers are honored
    // only from the player character who leads it, and only when present.
    law_changes: z.array(z.object({ law: z.nativeEnum(FactionLawKind), change: z.enum(['ENACT', 'REPEAL']) })).max(3).optional(),
    matter_answer: z.enum(['GRANT', 'REFUSE', 'FACE', 'BUY_OFF', 'CAST_OUT', 'STEP_DOWN']).optional(),
    new_leader: z.string().max(SHORT_TEXT).optional(),
    // The leader called back whatever letters are still on the road to it.
    letters_recalled: z.boolean().optional(),
    // An order about war from the player character who leads it (lib/game/command.ts).
    war_order: z.object({
      action: z.enum(['DECLARE_WAR', 'SEEK_PEACE', 'REFUSE_PEACE', 'MARCH', 'FOLLOW_WAR']),
      place: z.string().max(SHORT_TEXT).optional(),
      faction: z.string().max(SHORT_TEXT).optional(),
      agreed: z.boolean().optional()
    }).optional(),
    // What the player character who leads it swears to another faction, or stops swearing (lib/game/pacts.ts).
    pact_order: z.object({
      action: z.enum(['OFFER', 'ACCEPT', 'REFUSE', 'BREAK']),
      kind: z.enum(['TRUCE', 'AID', 'PROTECT_THEM', 'PROTECT_US']).optional(),
      faction: z.string().max(SHORT_TEXT),
      agreed: z.boolean().optional()
    }).optional()
  })
})

// Organic advancement schemas
export const StatIncreaseSchema = z.object({
  stat_key: z.string(),
  // #384/#393: PbtA advancement moves one stat by one. Anything else is a
  // hallucination, and advancement.ts's own budget assumes +1 steps.
  delta: boundedDelta(MAX_STAT_INCREASE_DELTA_PER_ENTRY),
  reason: z.string()
})

// id is never accepted from the AI — the engine derives it from name (see
// buildPerkFromAI in lib/game/advancement.ts), the same pattern MoveSchema
// already uses for the same dedup-across-rephrasings reason.
export const PerkSchema = z.object({
  name: z.string(),
  description: z.string(),
  tags: z.array(z.string()).optional()
})

export const MoveSchema = z.object({
  name: z.string(),
  trigger: z.string(),
  description: z.string()
})

export const OrganicAdvancementSchema = z.object({
  character_id: z.string(),
  stat_increases: z.array(StatIncreaseSchema).optional(),
  new_perks: z.array(PerkSchema).optional(),
  new_moves: z.array(MoveSchema).optional()
})

// Location changes schema
export const LocationChangesSchema = z.object({
  name: z.string(),
  is_new: z.boolean().optional(),       // true when registering a new location
  description: z.string().max(MEDIUM_TEXT).optional(),   // what this place looks like / feels like
  location_type: z.string().max(SHORT_TEXT).optional(), // town, dungeon, wilderness, inn, building, etc.
  gm_notes_append: z.string().max(LONG_TEXT).optional(),
  world: z.string().max(SHORT_TEXT).optional(), // only on another world than the party's
  // Corruption gate (#83). min = only the marked may pass; max = the
  // marked are turned away. Both omitted (the default) means ungated.
  // Bounded 0-5 to match the corruption track.
  min_corruption: z.number().int().min(0).max(5).optional(),
  max_corruption: z.number().int().min(0).max(5).optional()
})

// Structured payout applied deterministically when a quest's status becomes
// COMPLETED this turn (see lib/game/stateUpdater.ts) — `reward` above stays
// free-form flavor text; this is what actually gets granted, the same way
// pc_changes' resource/inventory/standing changes are structured rather than
// left to a free-text description the code would have to guess at.
export const RewardGrantSchema = z.object({
  character_names: z.array(z.string()).optional(), // recipients; absent/empty = every living party member
  // #445 (F-14): non-negative because questRewards already floors it at 0
  // (`Math.max(0, clampGoldDelta(grant.gold))`) — a negative reward is a
  // fine that the reward path has no way to express, so it is a malformed
  // entry rather than a small one.
  gold: boundedAmount(MAX_GOLD_AMOUNT_PER_ENTRY).optional(),
  items: z.array(InventoryItemSchema).optional(),
  standing_changes: z.array(StandingChangeSchema).optional(),
  // Who is footing the bill. When this names a real faction, the payout
  // becomes a TRANSFER: the faction loses what it pays, and a faction that
  // can't afford the promise defaults on part of it (see
  // lib/game/factionPayout.ts). Omit for a personal or unaffiliated payer,
  // which pays in full from nowhere exactly as before.
  //
  // Named explicitly rather than inferred from standing_changes or the
  // quest's giver text: deducing a payer from adjacent fields is the
  // guesswork this engine avoids, and getting it wrong bankrupts an
  // institution that was never involved. The quest's resolved giver faction
  // is used as a fallback, because that link IS a fact rather than a guess.
  paid_by_faction: z.string().max(SHORT_TEXT).optional()
})

// Quest lifecycle schema (see lib/game/stateUpdater.ts quest handling)
export const QuestChangeSchema = z.object({
  name: z.string(),
  is_new: z.boolean().optional(),
  changes: z.object({
    description: z.string().max(MEDIUM_TEXT).optional(),
    objective: z.string().max(MEDIUM_TEXT).optional(),
    given_by: z.string().max(SHORT_TEXT).optional(),
    reward: z.string().max(MEDIUM_TEXT).optional(),
    status: z.enum(['ACTIVE', 'COMPLETED', 'FAILED', 'ABANDONED']).optional(),
    progress_append: z.string().max(MEDIUM_TEXT).optional(),
    // Corruption gate (#83). min = only the marked may pass; max = the
    // marked are turned away. Both omitted (the default) means ungated.
    // Bounded 0-5 to match the corruption track.
    min_corruption: z.number().int().min(0).max(5).optional(),
    max_corruption: z.number().int().min(0).max(5).optional(),
    reward_grant: RewardGrantSchema.optional()
  })
})

// A corruption bargain narrated to a character this scene — persisted so
// the character's NEXT action can mechanically invoke it (corruption
// surge at roll time). Only meaningful in campaigns with a theme.
export const BargainOfferSchema = z.object({
  character_name_or_id: z.string(),
  offer: z.string()
})

// Who knows what (lib/game/secrets.ts).
export const SecretChangeSchema = z.object({
  action: z.enum(['new', 'learn', 'suspect', 'expose']),
  id: z.string().max(SHORT_TEXT).optional(),
  about: z.string().max(SHORT_TEXT).optional(),
  secret: z.string().max(MEDIUM_TEXT).optional(),
  true_identity: z.string().max(SHORT_TEXT).optional(),
  known_by: z.array(z.string().max(SHORT_TEXT)).optional(),
  weight: z.enum(['minor', 'serious', 'ruinous']).optional(),
  who: z.array(z.string().max(SHORT_TEXT)).optional(),
  how: z.string().max(MEDIUM_TEXT).optional(),
  subject_aware: z.boolean().optional(),
})

// A secret held over somebody (lib/game/leverage.ts).
export const LeverageChangeSchema = z.object({
  action: z.enum(['press', 'yield', 'refuse']),
  id: z.string().max(SHORT_TEXT).optional(),
  secret: z.string().max(MEDIUM_TEXT).optional(),
  who: z.array(z.string().max(SHORT_TEXT)).optional(),
  over: z.string().max(SHORT_TEXT).optional(),
  want: z.enum(['coin', 'law', 'office', 'truce', 'secret', 'favor']).optional(),
  terms: z.string().max(MEDIUM_TEXT).optional(),
  // schema-number-exempt: clamped where it is applied (lib/game/leverage.ts).
  amount: z.number().optional(),
  law: z.nativeEnum(FactionLawKind).optional(),
})

// Who lied, and who noticed (lib/game/lies.ts).
export const LieChangeSchema = z.object({
  action: z.enum(['tell', 'catch']),
  id: z.string().max(SHORT_TEXT).optional(),
  liar: z.string().max(SHORT_TEXT).optional(),
  claim: z.string().max(MEDIUM_TEXT).optional(),
  truth: z.string().max(MEDIUM_TEXT).optional(),
  about: z.string().max(SHORT_TEXT).optional(),
  motive: z.string().max(MEDIUM_TEXT).optional(),
  covers: z.string().max(SHORT_TEXT).optional(),
  who: z.array(z.string().max(SHORT_TEXT)).optional(),
  how: z.string().max(MEDIUM_TEXT).optional(),
  public: z.boolean().optional(),
})

// World updates schema
export const WorldUpdatesSchema = z.object({
  new_timeline_events: z.array(TimelineEventSchema).optional(),
  clock_changes: z.array(ClockChangeSchema).optional(),
  npc_changes: z.array(NPCChangesSchema).optional(),
  pc_changes: z.array(PCChangesSchema).optional(),
  faction_changes: z.array(FactionChangesSchema).optional(),
  location_changes: z.array(LocationChangesSchema).optional(),
  quest_changes: z.array(QuestChangeSchema).optional(),
  bargain_offers: z.array(BargainOfferSchema).optional(),
  secret_changes: z.array(SecretChangeSchema).optional(),
  leverage_changes: z.array(LeverageChangeSchema).optional(),
  lie_changes: z.array(LieChangeSchema).optional(),
  organic_advancement: z.array(OrganicAdvancementSchema).optional(),
  notes_for_gm: z.string().optional()
})

// Time passage schema. days/hours drive the actual date/world-turn math
// (elapsedInGameHours in lib/game/tick/pacing.ts, clamped there against an
// absurd single-scene report) — there is no free-text date override field;
// one existed previously but was never read consistently (a report using
// it alone banked zero hours toward the world-turn clock while still
// jumping the displayed date), so it's not part of the contract.
//
// days/hours require at least one to actually be present (0 is fine — an
// instant exchange should say so) rather than letting the whole object be
// silently absent. Before this, the AI could (and in practice did) just
// omit time_passage entirely on some responses, which meant zero hours
// ever banked toward the world-turn clock for that exchange with no
// signal anything was wrong — nothing failed validation, so the existing
// "reformat and retry" loop (validation.ts) never had a reason to kick in.
export const TimePassageSchema = z.object({
  // schema-number-exempt: these are the two fields in this file that
  // legitimately carry a FRACTION — "half a day", "two and a half hours" —
  // so the .int() every bounded helper here applies would reject real
  // answers. elapsedInGameHours (tick/pacing.ts) already floors at 0 and
  // clamps to MAX_TIME_PASSAGE_HOURS_PER_SCENE, and coerces through
  // `Number(x) || 0`, so an absurd or non-numeric value is bounded there
  // rather than dropping the whole time_passage — which would silently
  // bank zero hours toward the world-turn clock, the exact failure this
  // schema's own .refine() below exists to prevent.
  days: z.number().optional(),
  hours: z.number().optional(),
  quicker_because: z.string().optional(),
  description: z.string().optional()
}).refine((v) => v.days !== undefined || v.hours !== undefined, {
  message: 'time_passage must report at least one of days or hours — use 0 if truly no time passed (e.g. mid-conversation), never omit it',
})

// Scene progress ledger (see prisma/schema.prisma's Scene.progressState
// comment and lib/game/worldUpdaters/sceneProgress.ts). Two shapes,
// deliberately not conflated:
//   new_established_facts / new_resolved_beats — EVENTS, appended to the
//     scene's running log. Short and atomic on purpose: "The bridge is
//     out," not a paragraph.
//   active_conflict / npc_intentions — STATE, the CURRENT value, replaced
//     wholesale each time (never appended) — omit active_conflict entirely
//     when it hasn't changed since last exchange rather than repeating it.
// All optional: a quiet exchange with nothing new to report sends none of
// this, which is itself meaningful (see lastProgressExchange in the
// applier — no progress reported is a real stall signal, not an error).
export const SceneProgressSchema = z.object({
  new_established_facts: z.array(z.string().max(SHORT_TEXT)).optional(),
  new_resolved_beats: z.array(z.object({
    text: z.string().max(MEDIUM_TEXT),
    // Significant beats also become a real TimelineEvent (story log/wiki),
    // same bar as any other notable moment — most beats aren't.
    significant: z.boolean().optional()
  })).optional(),
  active_conflict: z.string().max(MEDIUM_TEXT).optional(),
  npc_intentions: z.array(z.object({
    npc_name_or_id: z.string().max(SHORT_TEXT),
    intention: z.string().max(MEDIUM_TEXT)
  })).optional()
})

// Full AI GM response schema
export const AIGMResponseSchema = z.object({
  scene_text: z.string().min(50, "Scene text must be at least 50 characters"),
  // A genuine 1-2 sentence past-tense recap of what happened this scene —
  // NOT scene_text itself. Feeds the Story Log/campaign history view
  // (generateCampaignLog in sceneResolver.ts), which previously had no
  // real summary to show and instead naively truncated scene_text by
  // splitting on punctuation — breaking mid-quote, mid-abbreviation, and
  // producing sentence fragments instead of an actual summary. Optional
  // so a response that's otherwise valid doesn't fail validation over a
  // missing recap; generateCampaignLog falls back to the old truncation
  // only when this is absent (e.g. a repaired/degraded response).
  scene_summary: z.string().min(10).optional(),
  // Outcome adherence (#93). The narrator reports which band it actually
  // narrated for each character whose action was pre-rolled, and the engine
  // compares that to what it rolled. Asking is the only honest way to check
  // this — classifying prose as "reads like a miss" needs a second model
  // call and would be wrong often enough to get the check ignored.
  //
  // Optional, and a mismatch never blocks or rewrites anything: this is a
  // measurement, because a constraint nobody measures is a request. See
  // lib/game/outcomeAdherence.ts.
  outcome_echo: z.array(z.object({
    character_name_or_id: z.string().max(SHORT_TEXT),
    outcome: z.enum(['strongHit', 'weakHit', 'miss']),
    // #232: which move from MECHANICAL_OUTCOMES's weakHit/miss menu was
    // actually used, so variety can be measured instead of assumed. Free
    // text, not an enum — an enum here would fail the whole outcome_echo
    // entry (and trigger a repair-loop retry) on any phrasing drift,
    // which is exactly the "constraint nobody measures is a request"
    // problem this exists to close, just relocated to schema validation.
    // moveVariety.ts's normalizeMoveUsed does the lenient classification
    // instead, on read, the same way this whole field is measured, not
    // enforced. Omitted entirely for strongHit (nothing to pick from a
    // menu that doesn't apply).
    move_used: z.string().max(SHORT_TEXT).optional(),
  })).optional(),
  // Required, not optional — see TimePassageSchema's own comment for why:
  // an absent time_passage silently banked zero hours with no validation
  // failure to catch it. Required here routes a response that skips it
  // through the same reformat-and-retry loop as any other schema
  // violation (validation.ts) instead of resolving successfully.
  time_passage: TimePassageSchema,
  world_updates: WorldUpdatesSchema,
  // Optional — see SceneProgressSchema's own comment for why "nothing
  // reported" is meaningful rather than treated as a missing field.
  scene_progress: SceneProgressSchema.optional()
})

// Minimal fallback schema - just scene text
export const MinimalAIResponseSchema = z.object({
  scene_text: z.string().min(10, "Scene text must be at least 10 characters")
})

// ---------------------------------------------------------------------------
// Background world-turn response (callAIForWorldTurn)
// ---------------------------------------------------------------------------
//
// The offscreen/world-turn call writes through the SAME applyWorldUpdates
// path scene resolution does, but historically returned a bare
// JSON.parse(content) with no schema at all — so every bound the main
// response contract enforces (harm 0-6, threat_level's enum, etc.) was
// simply absent on this path. These reuse the identical per-entity schemas
// rather than redeclaring looser copies, so the two paths can't drift.
//
// Deliberately a subset of WorldUpdatesSchema: no pc_changes (offscreen
// events don't touch player characters) and no clock_changes (clock
// advancement is worldTurn.ts's own deterministic job, not the AI's).

export const OffscreenEventSchema = z.object({
  title: z.string(),
  summary_public: z.string(),
  // GM-side detail is pure narrative with no mechanical power, so a
  // response that omits it degrades to an empty string rather than
  // failing the whole turn over it.
  summary_gm: z.string().optional().default('')
})

export const AmbitionPickSchema = z.object({
  faction_id: z.string(),
  category: z.string(),
  name: z.string(),
  description: z.string().optional()
})

export const WorldTurnUpdatesSchema = z.object({
  // #385: the offscreen variant — no lethal fields. See its own comment.
  npc_changes: z.array(OffscreenNPCChangesSchema).optional(),
  faction_changes: z.array(FactionChangesSchema).optional(),
  location_changes: z.array(LocationChangesSchema).optional(),
  secret_changes: z.array(SecretChangeSchema).optional()
})

export const WorldTurnResponseSchema = z.object({
  offscreen_events: z.array(OffscreenEventSchema).optional().default([]),
  gm_notes: z.string().optional().default(''),
  world_updates: WorldTurnUpdatesSchema.optional(),
  ambition_picks: z.array(AmbitionPickSchema).optional()
})

// Narrative-only degradation tier: if the full parse fails, the events and
// notes are still safe to keep (they mutate nothing), while the
// state-mutating halves — world_updates and ambition_picks — are dropped
// rather than passed through unvalidated. This is the whole point of the
// ladder: a malformed faction_changes entry must never reach the DB writer
// just because the narrative around it happened to parse.
export const WorldTurnNarrativeOnlySchema = z.object({
  offscreen_events: z.array(OffscreenEventSchema).optional().default([]),
  gm_notes: z.string().optional().default('')
})

export type WorldTurnResponseValidated = z.infer<typeof WorldTurnResponseSchema>

// Type exports for TypeScript
export type AIGMResponseValidated = z.infer<typeof AIGMResponseSchema>
export type MinimalAIResponse = z.infer<typeof MinimalAIResponseSchema>
export type WorldUpdates = z.infer<typeof WorldUpdatesSchema>
export type TimePassage = z.infer<typeof TimePassageSchema>
export type SceneProgress = z.infer<typeof SceneProgressSchema>
export type PCChanges = z.infer<typeof PCChangesSchema>
export type RelationshipChange = z.infer<typeof RelationshipChangeSchema>
export type OrganicAdvancement = z.infer<typeof OrganicAdvancementSchema>

// ---------------------------------------------------------------------------
// #381: the action classifier
// ---------------------------------------------------------------------------
//
// The classifier is a second AI call that decides every INPUT to the dice
// roll: which move, which stat, which capability, which faction's standing
// and which NPC's rapport apply, whether a bargain was accepted, and where
// the character ends up standing. computeMechanics is then genuinely pure
// and covered by exact golden vectors — but the arithmetic being honest
// says nothing about the numbers fed into it.
//
// This surface had NO schema at all. parseClassifications was a hand-rolled
// type filter that accepted `stat_key` as any string and silently fell back
// to 'cool' downstream, so a hallucinated or injected value passed straight
// through. Realistic swing is ~8 points on a 2-12 scale with bands at <=6 /
// 7-9 / >=10; structural maximum is ~29.
//
// Every other AI-output surface in the codebase goes through this file.
// This one was classified as "classification" rather than as "world
// updates" and so was never brought in.
//
// The referential fields (faction_name, npc_name) are validated for SHAPE
// here and re-verified against the real campaign roster by the caller —
// shape alone cannot tell you whether a faction exists.
//
// Two different strictnesses on purpose, because the two failure modes are
// not symmetric:
//
//   - Fields where a wrong value MOVES THE ROLL (stat_key) are a closed
//     set with no coercion. An out-of-set value drops that classification
//     entirely, so the action resolves freeform. That is a visible
//     degradation; silently becoming 'cool' was a 6-point swing decided by
//     a hallucination.
//   - Fields where the conservative value is strictly safer than losing
//     the roll (accepts_bargain, engagement, moves_to_zone, the nullable
//     ids) use .catch(), so a malformed value becomes the neutral default
//     rather than throwing the whole action away. Dropping a roll because
//     a boolean arrived as the string "yes" would be a worse outcome for
//     the player than treating the bargain as unaccepted.
//
// stat_key is optional here and required by parseClassifications for
// anything other than "no_roll" — a no_roll classification has no stat to
// name, and demanding one would drop exactly the classifications that are
// least risky.
export const ActionClassificationSchema = z.object({
  action_index: z.number().int().min(0),
  move_name: z.string().min(1),
  // Null as well as absent: with nothing to roll the model often says so outright.
  stat_key: z.enum(['cool', 'hard', 'hot', 'sharp', 'weird']).nullish(),
  capability_key: z.string().nullable().optional().catch(null).default(null),
  faction_name: z.string().nullable().optional().catch(null).default(null),
  npc_name: z.string().nullable().optional().catch(null).default(null),
  accepts_bargain: z.boolean().optional().catch(false).default(false),
  breaks_law: z.boolean().optional().catch(false).default(false),
  matched_signature_id: z.string().nullable().optional().catch(null).default(null),
  engagement: z.enum(['melee', 'ranged', 'social']).nullable().optional().catch(null).default(null),
  moves_to_zone: z.enum(['close', 'near', 'far', 'distant']).nullable().optional().catch(null).default(null),
  tends_to: z.string().nullable().optional().catch(null).default(null),
  against: z.string().nullable().optional().catch(null).default(null),
  danger: z.enum(['light', 'serious', 'deadly']).nullable().optional().catch(null).default(null),
})

// The ENVELOPE only. Entries are validated one at a time by
// parseClassifications, because z.array fails wholesale: one malformed
// entry would throw away every other action's classification in the same
// exchange, turning a single hallucinated field into a whole-party loss of
// mechanics. Per-entry validation degrades one action to freeform instead.
export const ActionClassificationResponseSchema = z.object({
  classifications: z.array(z.unknown()),
})

export type ActionClassificationValidated = z.infer<typeof ActionClassificationSchema>
