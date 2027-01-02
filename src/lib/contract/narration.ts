// src/lib/contract/narration.ts
//
// What a told turn is made of, as the code that applies it receives it.
// schema.ts beside it is what is checked when it arrives.

import type { FactionLawKind } from '@prisma/client'
import type { BodyPart } from './bodyParts'
import type { Answer } from '@/lib/game/laws'
import type { SecretChange } from '@/lib/game/secrets'
import type { LeverageChange } from '@/lib/game/leverage'
import type { LieChange } from '@/lib/game/lies'
import type { SceneProgress } from './schema'

/**
 * AI GM Response Structure
 * This is what we expect back from the AI after resolving a scene
 */
export interface AIGMResponse {
  scene_text: string // The narrated resolution
  // A genuine 1-2 sentence past-tense recap of what happened this scene —
  // not the same text as scene_text. Feeds the Story Log/campaign history
  // view (generateCampaignLog in sceneResolver.ts).
  scene_summary?: string
  time_passage?: {
    // How much in-game time has passed in this exchange — the engine
    // derives the new date and banks world-turn hours from days/hours
    // alone (see elapsedInGameHours in lib/game/tick/pacing.ts, which
    // clamps a single scene to MAX_TIME_PASSAGE_HOURS_PER_SCENE); there is
    // no separate date-string override field.
    days?: number // Days elapsed
    hours?: number // Hours elapsed (in addition to days)
    quicker_because?: string // Why a journey took less than the road would
    description?: string // Optional: describe the time passage (e.g., "Several hours later", "The next morning")
  }
  // Scene progress ledger (see prisma/schema.prisma's Scene.progressState
  // and lib/game/worldUpdaters/sceneProgress.ts) — what this exchange
  // established/resolved, and the scene's current active conflict/NPC
  // intentions. Applied by sceneResolver.ts alongside world_updates, not
  // inside applyWorldUpdates's transaction — it's scene-level bookkeeping,
  // not an entity-state write.
  scene_progress?: SceneProgress
  world_updates: {
    new_timeline_events?: Array<{
      title: string
      summary_public: string
      summary_gm: string
      is_offscreen: boolean
      visibility: 'PUBLIC' | 'GM_ONLY' | 'MIXED'
    }>
    clock_changes?: Array<{
      clock_name_or_id: string
      delta: number // +1, +2, -1, etc.
    }>
    npc_changes?: Array<{
      npc_name_or_id: string
      is_new?: boolean // true when introducing a brand-new NPC mid-scene
      changes: {
        description?: string // Short description for new NPCs
        notes_append?: string
        // New or updated long-term goal — a new NPC's starting goal, or a
        // fresh direction for an existing major NPC whose previous goal
        // just completed.
        goals?: string
        voice?: string // How they speak, for new NPCs
        // Minimal harm tracking (see NPC.harm in schema.prisma) — mirrors
        // pc_changes.harm_damage below, applied via the same engine harm math.
        harm_damage?: number
        // Names the PC whose action dealt this damage, so their equipped
        // weapon's damage bonus applies. Omit for damage with no clear
        // attacking PC (a trap, another NPC, an environmental hazard).
        harm_damage_dealt_by?: string
        harm_healing?: number
        // A faction's name, or "NONE" when they leave without joining one.
        serves_faction?: string
      }
    }>
    pc_changes?: Array<{
      character_name_or_id: string
      changes: {
        harm_damage?: number // Apply this much harm
        // Where the blow landed, and whether it took that part off for good
        harm_to?: BodyPart
        maimed?: boolean
        harm_healing?: number // Heal this much harm
        conditions_add?: Array<{
          id?: string
          name: string
          category: 'Physical' | 'Emotional' | 'Special'
          description: string
          mechanicalEffect?: string
          // Enforced counterparts to the free text above (#88) — see
          // lib/game/harm.ts.
          harmPerScene?: number
          statModifiers?: { cool?: number; hard?: number; hot?: number; sharp?: number; weird?: number }
        }>
        conditions_remove?: string[] // IDs or names of conditions to remove
        location?: string
        // Phase 14: Relationship changes
        relationship_changes?: Array<{
          entity_id: string // NPC or faction ID
          entity_name: string // For logging
          trust_delta?: number
          tension_delta?: number
          respect_delta?: number
          fear_delta?: number
          reason: string // Why this changed (for GM notes)
        }>
        // Phase 14: Consequence changes
        consequences_add?: Array<{
          // 'debt' is an alias, not a consequence array: it's routed into
          // the real Debt model (see debtChangeFromConsequence, #69), which
          // is why the three fields below exist. Nothing is written to
          // consequences.debts.
          type: 'promise' | 'debt' | 'enemy' | 'longTermThreat'
          description: string
          counterparty_name?: string
          counterparty_type?: 'npc' | 'faction'
          direction?: 'owed_by_character' | 'owed_to_character'
        }>
        consequences_remove?: string[] // Descriptions of consequences to remove
        // A rung from the campaign's declared ladder. Closed shape: the GM
        // moves a character ALONG the ladder, never invents a rung.
        advancement_tier?: string
        // Physical appearance changes (scars, lost limbs, etc.)
        appearance_changes?: {
          description: string // New or updated appearance text
          append?: boolean // If true, append to existing; if false, replace
        }
        // Personality evolution (trauma, character development)
        personality_changes?: {
          description: string // New or updated personality text
          append?: boolean // If true, append to existing; if false, replace
        }
        // Equipment changes (weapons, armor, accessories)
        equipment_changes?: {
          weapon?: { action: 'add' | 'remove' | 'replace', value: string }
          armor?: { action: 'add' | 'remove' | 'replace', value: string }
          misc?: { action: 'add' | 'remove' | 'replace', value: string }
        }
        // Inventory changes (items gained/lost)
        inventory_changes?: {
          items_add?: Array<{
            id: string
            name: string
            quantity: number
            tags: string[]
            // Exact armor reduction (0-3) this item grants, if it's armor —
            // used in place of guessing one from the name string when this
            // item is equipped (see lib/game/inventory.ts's resolveArmorValue).
            armorValue?: number
            // Broad display categorization — purely informational.
            itemType?: 'weapon' | 'armor' | 'consumable' | 'quest' | 'currency' | 'misc'
            // Exact damage bonus (0-3) this item grants, if it's a weapon —
            // symmetric to armorValue (see resolveDamageBonus).
            damageBonus?: number
            // A consumable's mechanical payoff when used — 'heal' is
            // enforced (see resolveConsumableHeal), 'custom' is flavor-only.
            effect?: { kind: 'heal' | 'custom'; amount?: number; description: string }
          }>
          items_remove?: string[] // Item IDs or names to remove
          items_used?: Array<{ item: string; quantity?: number; on?: string }> // Used up, on whom; the one carrying it if left out
          items_modify?: Array<{
            id: string
            quantity_delta: number // +/- to adjust quantity
          }>
        }
        // Resource changes. Faction reputation is tracked through
        // standing_changes (a real, roll-feeding number), not here —
        // don't invent a separate reputation field.
        resource_changes?: {
          gold_delta?: number // +/- gold
          contacts_add?: string[]
          contacts_remove?: string[]
        }
        // Someone treats a Taken Out (harm 6) character's wounds
        medical_attention?: {
          skill: 'basic' | 'trained' | 'expert'
          has_supplies: boolean
        }
        // A stretch of real rest the fiction gave them, graded by shelter
        rest_quality?: 'poor' | 'adequate' | 'excellent'
        // Player-driven choice to die for something that matters
        heroic_sacrifice?: {
          circumstances: string
          effect: string
        }
        // Knowledge-relative sheet: what the fiction revealed, unlocked,
        // or exercised — see lib/game/capabilities.ts CapabilityChange.
        capability_changes?: Array<{
          capability_key: string
          change: 'glimpse' | 'unlock' | 'progress'
          is_new?: boolean
          name?: string
          domain?: string
          framed_label?: string
          hint?: string
          reason: string
        }>
        // Debt economy: favors incurred or settled — see lib/game/debts.ts.
        debt_changes?: Array<{
          counterparty_name: string
          counterparty_type: 'npc' | 'faction'
          direction: 'owed_by_character' | 'owed_to_character'
          action: 'incur' | 'call' | 'resolve'
          outcome?: 'honored' | 'refused' | 'forgiven'
          description: string
          reason: string
        }>
        // Promises made, kept or broken — see lib/game/pledges.ts.
        promise_changes?: Array<{
          by?: string
          action: 'make' | 'keep' | 'break' | 'release' | 'extend' | 'fail'
          to?: string
          description: string
          weight?: 'casual' | 'given' | 'sworn'
          due_in_days?: number
          needs_alive?: string
          about?: string[]
          outcome?: string
          at_fault?: boolean
          they_know?: boolean
        }>
        // Faction standing shifts earned this scene — see lib/game/standing.ts.
        standing_changes?: Array<{
          faction_name: string
          delta: number
          reason: string
        }>
        // Corruption mark (see lib/game/corruption.ts) — ONLY meaningful in
        // campaigns with a corruption theme; server clamps to 1 mark/scene.
        corruption_change?: {
          marks: number
          reason: string
        }
      }
    }>
    faction_changes?: Array<{
      faction_name_or_id: string
      is_new?: boolean // true when introducing a brand-new faction mid-campaign
      changes: {
        description?: string // Short description for new factions
        goals?: string       // Long-term goals for new factions
        current_plan?: string
        threat_level?: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME'
        gm_notes_append?: string
        // World Sim Phase 6: only set when a player character who leads
        // this faction makes a strategic decision in-scene — see
        // schema.ts's FactionChangesSchema for the full reasoning.
        goal?: 'EXPAND' | 'DEFEND' | 'ENRICH' | 'DESTABILIZE_RIVAL' | 'CONSOLIDATE'
        // Word a player character deliberately put about, true or not.
        rumor_spread?: 'WEAK' | 'STRONG'
        // How a faction is run (lib/game/rule.ts).
        law_changes?: Array<{ law: FactionLawKind; change: 'ENACT' | 'REPEAL' }>
        matter_answer?: Answer
        new_leader?: string
        war_order?: { action: 'DECLARE_WAR' | 'SEEK_PEACE' | 'REFUSE_PEACE' | 'MARCH' | 'FOLLOW_WAR'; place?: string; faction?: string; agreed?: boolean }
        pact_order?: { action: 'OFFER' | 'ACCEPT' | 'REFUSE' | 'BREAK'; kind?: 'TRUCE' | 'AID' | 'PROTECT_THEM' | 'PROTECT_US'; faction: string; agreed?: boolean }
      }
    }>
    location_changes?: Array<{
      name: string
      is_new?: boolean       // true when registering a location for the first time
      description?: string   // what this place looks, feels, smells like
      location_type?: string // town, dungeon, wilderness, inn, building, etc.
      world?: string         // only when it is on another world than the party's
      gm_notes_append?: string
    }>
    // Corruption bargains narrated this scene — persisted so the
    // character's NEXT action can mechanically invoke them (surge bonus
    // at roll time). Only meaningful in campaigns with a corruption theme.
    // Who knows what (lib/game/secrets.ts).
    secret_changes?: SecretChange[]
    // A secret held over somebody (lib/game/leverage.ts).
    leverage_changes?: LeverageChange[]
    // Who lied, and who noticed (lib/game/lies.ts).
    lie_changes?: LieChange[]
    bargain_offers?: Array<{
      character_name_or_id: string
      offer: string
    }>
    // Quest lifecycle: open when the fiction hands the party a job/goal,
    // append progress beats as scenes advance it, close when it settles.
    quest_changes?: Array<{
      name: string
      is_new?: boolean // true when a quest is taken on for the first time
      changes: {
        description?: string // what this quest is, for new quests
        objective?: string   // what "done" looks like
        given_by?: string    // NPC/faction that issued it
        reward?: string      // what was promised, if anything (flavor text only — see reward_grant)
        status?: 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'ABANDONED'
        progress_append?: string // one beat of progress made THIS scene
        // Structured payout, applied deterministically when status becomes
        // COMPLETED this turn — the actual mechanism behind `reward` above.
        // Only meaningful alongside status: 'COMPLETED'.
        reward_grant?: {
          character_names?: string[] // recipients; absent/empty = every living party member
          gold?: number
          items?: Array<{
            id: string; name: string; quantity: number; tags: string[]
            armorValue?: number
            itemType?: 'weapon' | 'armor' | 'consumable' | 'quest' | 'currency' | 'misc'
            damageBonus?: number
            effect?: { kind: 'heal' | 'custom'; amount?: number; description: string }
            // Worth and scarcity — both mechanically read, see itemValue.ts.
            value?: number
            rarity?: 'common' | 'uncommon' | 'rare' | 'legendary'
          }>
          standing_changes?: Array<{ faction_name: string; delta: number; reason: string }>
          // The faction footing the bill, if one is. Makes the payout a
          // real transfer out of that faction's resources — see
          // lib/game/factionPayout.ts.
          paid_by_faction?: string
        }
      }
    }>
    organic_advancement?: Array<{
      character_id: string
      // Small, specific bonuses earned from a repeated pattern in what
      // this character has actually done — see ORGANIC CHARACTER GROWTH
      // below. id is derived server-side from name; don't invent one.
      new_perks?: Array<{
        name: string
        description: string
        tags?: string[]
      }>
      // Rare, narratively-earned signature tricks — see the <moves>
      // guidance below. id is derived server-side from name; don't invent one.
      new_moves?: Array<{
        name: string
        trigger: string
        description: string
      }>
    }>
    notes_for_gm?: string // AI's private notes for continuity
  }
}
