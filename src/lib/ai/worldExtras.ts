// src/lib/ai/worldExtras.ts
// Second-stage world generation: origin archetypes (playbook cards) and
// the corruption theme. Runs right after generateWorldFromTemplate at
// campaign creation, taking the freshly generated factions/capabilities/
// stat labels as input so archetypes reference real entities. Separate
// call because the main world-gen prompt is already at its token budget.
//
// Fail-open like the rest of world generation: null just means the
// campaign has no archetype cards (blank wizard still works) and/or no
// corruption track (which is also the CORRECT output for a universe whose
// fiction has no devil's-bargain concept — absence is a feature here).

import { tidyVoice, VOICE_BRIEF } from '@/lib/game/voices'
import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { validateStats } from '@/lib/game/advancement'
import { MAX_CORRUPTION, CorruptionTheme } from '@/lib/game/corruption'
import { HarmTheme, parseHarmTheme } from '@/lib/game/harm'
import { slugifyCapabilityKey } from '@/lib/game/capabilities'
import type { GeneratedCapability, GeneratedStatLabels, GeneratedNPC, GeneratedLocation } from './worldGenerator'
import {
  parseAdvancementTrack, withKnownTakes,
  classifyAdvancementTrack,
  type AdvancementTrack,
  type AdvancementTrackOutcome,
} from '@/lib/game/advancementTrack'
import { chatApiKey } from '@/lib/ai/provider'
import { parseStart, START_RULES } from '@/lib/game/cardStarts'
import { PURSE_RULE, readPurse, type Purse } from '@/lib/game/startingMoney'
import { foldStats } from '@/lib/game/statLabels'

// Not exported: only referenced structurally (via GeneratedArchetype.startingTie)
// by the one external importer, GeneratedWorldExtras — nothing imports this
// type by name.
interface GeneratedArchetypeTie {
  kind: 'debt_owed_by_character' | 'debt_owed_to_character' | 'faction_standing'
  counterparty_type: 'npc' | 'faction'
  counterparty_name: string
  description: string
  standing_value?: number // only for faction_standing, -2..+2
}

export interface GeneratedArchetype {
  name: string
  description: string
  originFamiliarity: 'NATIVE' | 'NEWCOMER' | 'OUTSIDER'
  suggestedStats: Record<string, number> | null
  startingGear: {
    weapon?: string
    armor?: string
    misc?: string
    items?: Array<{ name: string; quantity: number; tags: string[] }>
    money?: Purse
  } | null
  startingTie: GeneratedArchetypeTie | null
  backstoryPrompts: string[]
  glimpseCapabilityKeys: string[]
  /** See lib/game/cardStarts.ts. */
  startingTier: string | null
  startingCapabilityKeys: string[]
}

export interface GeneratedWorldExtras {
  archetypes: GeneratedArchetype[]
  corruptionTheme: CorruptionTheme | null
  /**
   * What this world calls its harm track. Unlike corruptionTheme, null here
   * is not "this world has no such concept" — every world has injury. It
   * means the model declined or fumbled it, and the built-in wording stands
   * in (see harmThemeFor).
   */
  harmTheme: HarmTheme | null
  advancementTrack: AdvancementTrack | null
  /**
   * WHY advancementTrack is null, when it is. A null track is a valid answer
   * ('declined') and also what a fumbled or missing field produces
   * ('unusable') — callers that report the outcome to a person must be able
   * to tell those apart, or a generation failure reads as a fact about the
   * universe.
   */
  advancementTrackOutcome: AdvancementTrackOutcome
  // Notable NPCs/locations, generated here rather than in the main
  // world-gen call (worldGenerator.ts) — that call is already at its own
  // token budget, and a truncated response there fails JSON.parse
  // entirely, silently zeroing out factions/capabilities/fronts too, not
  // just these. This call fails independently: losing npcs/locations to a
  // truncated or failed response still leaves the world's load-bearing
  // content (factions etc.) untouched.
  npcs: GeneratedNPC[]
  locations: GeneratedLocation[]
}

interface FactionForExtras {
  name: string
  description: string
}

export const ARCHETYPE_SHAPE = `{
      "name": "Evocative in-world archetype name",
      "description": "1-2 sentence pitch a new player reads on a card",
      "origin_familiarity": "NATIVE | NEWCOMER | OUTSIDER",
      "suggested_stats": {"cool": 0, "hard": 0, "hot": 0, "sharp": 0, "weird": 0},
      "starting_gear": {"weapon": "...", "armor": "...", "misc": "...", "items": [{"name": "...", "quantity": 1, "tags": ["..."]}], "money": "none | little | enough | plenty"},
      "starting_tie": {"kind": "debt_owed_by_character | debt_owed_to_character | faction_standing", "counterparty_type": "npc | faction", "counterparty_name": "...", "description": "...", "standing_value": 1},
      "backstory_prompts": ["A question that helps the player write this archetype's backstory", "..."],
      "glimpse_capability_keys": ["capability-key-from-the-list-above"],
      "starting_rank": "label of a rank from this world's ladder, or none",
      "starting_capability_keys": ["capability-key-from-the-list-above"]
    }`

export const ARCHETYPE_RULES = `- suggested_stats: use the 5 keys cool/hard/hot/sharp/weird with integer values -2..+3, TOTAL must equal exactly +2, at most ONE stat may be +2 or higher
- starting_tie: reference a REAL faction from the list above when counterparty_type is "faction"; invent a fitting named NPC otherwise. kind "faction_standing" uses standing_value between -2 and +2 (a disgraced origin can start negative)
- glimpse_capability_keys: 0-3 keys, chosen ONLY from the capability list above, never secret ones
${START_RULES}
${PURSE_RULE}
- backstory_prompts: 2-3 questions each`

/** One archetype as a model gave it, held to the rules. Null when it is not one. */
export function readArchetype(
  a: any,
  validCapabilityKeys: Set<string>,
  /** Lower case. */
  factionNames: Set<string>,
  statLabels?: GeneratedStatLabels
): GeneratedArchetype | null {
  if (!a?.name || !a?.description) return null

  // Stats must be a legal PbtA array or we drop them (the card still
  // works — the wizard just keeps its defaults).
  let suggestedStats: Record<string, number> | null = null
  if (a.suggested_stats && typeof a.suggested_stats === 'object') {
    const candidate: Record<string, number> = {}
    for (const key of ['cool', 'hard', 'hot', 'sharp', 'weird']) {
      candidate[key] = Number(a.suggested_stats[key]) || 0
    }
    if (validateStats(candidate).valid) suggestedStats = foldStats(candidate, statLabels, true)
  }

  let startingTie: GeneratedArchetypeTie | null = null
  const tie = a.starting_tie
  if (
    tie?.kind && tie?.counterparty_name && tie?.description &&
    ['debt_owed_by_character', 'debt_owed_to_character', 'faction_standing'].includes(tie.kind) &&
    ['npc', 'faction'].includes(tie.counterparty_type)
  ) {
    // A faction tie must point at a real faction — an invented one
    // would seed a Debt/standing against nothing.
    if (tie.counterparty_type !== 'faction' || factionNames.has(String(tie.counterparty_name).toLowerCase())) {
      startingTie = {
        kind: tie.kind,
        counterparty_type: tie.counterparty_type,
        counterparty_name: String(tie.counterparty_name),
        description: String(tie.description),
        ...(tie.kind === 'faction_standing'
          ? { standing_value: Math.max(-2, Math.min(2, Number(tie.standing_value) || 1)) }
          : {}),
      }
    }
  }

  return {
    name: String(a.name),
    description: String(a.description),
    originFamiliarity: ['NATIVE', 'NEWCOMER', 'OUTSIDER'].includes(a.origin_familiarity)
      ? a.origin_familiarity : 'NATIVE',
    suggestedStats,
    startingGear: a.starting_gear && typeof a.starting_gear === 'object' ? {
      weapon: a.starting_gear.weapon ? String(a.starting_gear.weapon) : undefined,
      armor: a.starting_gear.armor ? String(a.starting_gear.armor) : undefined,
      misc: a.starting_gear.misc ? String(a.starting_gear.misc) : undefined,
      items: Array.isArray(a.starting_gear.items)
        ? a.starting_gear.items
            .filter((i: any) => i?.name)
            .map((i: any) => ({
              name: String(i.name),
              quantity: Math.max(1, Number(i.quantity) || 1),
              tags: Array.isArray(i.tags) ? i.tags.map(String) : [],
            }))
        : undefined,
      money: readPurse(a.starting_gear.money),
    } : null,
    startingTie,
    backstoryPrompts: Array.isArray(a.backstory_prompts) ? a.backstory_prompts.map(String).slice(0, 4) : [],
    glimpseCapabilityKeys: Array.isArray(a.glimpse_capability_keys)
      ? a.glimpse_capability_keys.map(String).filter((k: string) => validCapabilityKeys.has(k)).slice(0, 3)
      : [],
    ...parseStart({ ...a, starting_capability_keys: Array.isArray(a.starting_capability_keys) ? a.starting_capability_keys.filter((k: string) => validCapabilityKeys.has(k)) : [] }),
  }
}

export async function generateWorldExtras(
  campaignTitle: string,
  campaignDescription: string,
  universe: string,
  factions: FactionForExtras[],
  capabilities: GeneratedCapability[],
  statLabels?: GeneratedStatLabels,
  // Imported-canon excerpts (lib/lore/loreDigest.ts) — when present,
  // archetypes and the corruption theme must be grounded in them.
  loreDigest?: string
): Promise<GeneratedWorldExtras | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null

  const capabilityKeys = capabilities.map(c => `${slugifyCapabilityKey(c.name)} (${c.domain}, tier ${c.tier}${c.isSecret ? ', secret' : ''})`)
  const statLine = statLabels
    ? Object.entries(statLabels).map(([k, v]) => `${k} = "${v.label}"`).join(', ')
    : 'not named yet, so do not mention any stat by name'

  const prompt = `You are designing character-creation content for a tabletop RPG campaign.

Universe: ${universe}
Campaign: "${campaignTitle}"${campaignDescription ? `\nDescription: "${campaignDescription}"` : ''}
Factions in this world: ${factions.length > 0 ? factions.map(f => f.name).join(', ') : 'none yet'}
Learnable systems (capability keys): ${capabilityKeys.length > 0 ? capabilityKeys.join('; ') : 'none yet'}
The 5 character stats in this world's vocabulary: ${statLine}
${loreDigest ? `\nCANON LORE — excerpts from this universe's actual source material. Highest authority: archetypes should be recognizable entry points into THIS canon (its real roles, orders, professions), and the corruption theme must be something this canon's fiction genuinely treats as power-at-a-cost — not something invented to sound thematic.\n<canon>\n${loreDigest}\n</canon>` : ''}

Produce four things as JSON:

{
  "archetypes": [
    ${ARCHETYPE_SHAPE}
  ],
  "corruption_theme": {
    "name": "What this universe calls its power-at-a-cost",
    "description": "2-3 sentences: what this force is and why drawing on it costs the self",
    "stages": ["stage 1 (subtle)", "stage 2", "stage 3", "stage 4", "stage 5 (the point of no return)"],
    "bargain_guidance": "1-2 sentences on when a bargain fits this world's fiction"
  },
  "harm_theme": {
    "name": "What this universe calls the toll injury and exhaustion take (1-2 words)",
    "description": "1-2 sentences: what wearing down means here",
    "states": {
      "fine": "What this world calls someone still unhurt (1-2 words)",
      "impaired": "What it calls someone hurt but still going (1-2 words)",
      "taken_out": "What it calls someone out of the fight (1-3 words)"
    }
  },
  "advancement_track": {
    "tiers": [{"key": "stable-slug", "label": "What this world calls this rank", "description": "1 short sentence"}],
    "slot_groups": [{"key": "stable-slug", "label": "What this world calls this collection", "capacity": 4, "domain": "exact domain string from the capability list above"}],
    "rank_takes": ["exact domain string from the capability list above"]
  },
  "npcs": [
    {
      "name": "Full name",
      "description": "1 sentence: who they are and why they matter",
      "pronouns": "e.g. she/her, he/him, they/them",
      "importance": 3,
      "goals": "What they're after, 1 short phrase",
      "faction_name": "exact name of a faction from the list above, ONLY if they belong to one — omit entirely otherwise",
      "voice": "1 sentence: how they talk",
      "secret": {"content": "1 sentence: what they hide", "true_identity": "who they really are, ONLY if that is the secret", "shared_with": ["exact name of another npc in this list who also knows"]}
    }
  ],
  "locations": [
    {
      "name": "Place name",
      "description": "1 sentence: what it is and why it matters",
      "location_type": "town | city | wilderness | dungeon | building | landmark | etc",
      "owner_faction_name": "exact name of a faction from the list above, ONLY if that faction controls it — omit entirely otherwise"
    }
  ]
}

Rules for archetypes:
- Exactly 4 archetypes, each a genuinely different way to enter this world (vary origin_familiarity across them — include at least one OUTSIDER-style entry if the universe supports newcomers)
${ARCHETYPE_RULES}

Rules for advancement_track — read carefully:
- tiers is this universe's RANK LADDER in ascending order, lowest first, and the lowest rung must be the state a brand-new character is in (e.g. "unranked", "civilian", "apprentice"). Only include a ladder the fiction actually has an explicit name for
- slot_groups are BOUNDED collections a character fills — spell schools, sworn oaths, implant sockets. capacity is the hard maximum the fiction states. domain MUST be one of the capability domains listed above, exactly, because slots are counted from those capabilities rather than tracked separately
- rank_takes lists the capability domains a rank on that ladder is BUILT ON, when nobody in this fiction can hold a real rank without a power of one of those kinds. Leave it an empty array when a rank is a title, an office or a grade that somebody could be given without one
- If this universe has NO named rank ladder, return an empty tiers array. If it has no bounded collection, return an empty slot_groups array. If it has neither, return null for advancement_track. Returning null is a correct, expected answer — do not invent a progression system for a world that doesn't have one
- Do not invent a ladder out of vague power levels ("weak/strong/legendary"). A rank must be something characters in the fiction would actually say out loud

Rules for corruption_theme — read carefully:
- Corruption is what THIS universe's fiction treats as a devil's bargain: power that changes or spends the self in ways the character cannot control or undo (forbidden rites, a god's invasive influence, knowledge that erodes the knower)
- NEVER define corruption by aesthetics. A dark/shadow/blood-affinity power set is NOT corruption — in many settings those are ordinary, even heroic, power sources. Do not pick something corrupting just because it sounds sinister
- If this universe's fiction has NO genuine power-at-a-cost concept, return null for corruption_theme. Returning null is a correct, expected answer — do not invent a corruption mechanic for a world that doesn't have one
- stages: exactly ${MAX_CORRUPTION} in-fiction descriptions of what each accumulated mark looks like from the inside, subtle to irreversible

Rules for harm_theme:
- This is the track for physical and mental wear — what a fight, a fall or a long bad night costs. Name it the way people IN this world would: "Wounds", "Condition", "Integrity", "Strain", "Hull"
- States are what someone is CALLED at each level, not a description of it. A guard would say them out loud
- Never reuse the corruption theme's vocabulary. Harm is what the world does to you; corruption is what you trade away. A world can have both and they are not the same track
- Unlike corruption_theme, do NOT return null because the world seems gentle. Every world has injury, even if it calls it something mild

Rules for npcs:
- ${loreDigest ? '3-6 notable individuals, drawn from the canon lore by name wherever it names any (leaders, rivals, mentors, notorious figures); invent only to fill gaps' : '2-4 notable individuals who already have a place in this world'}
- importance: 4-5 only for figures who are genuinely pivotal (faction leaders, the face of a looming threat); 2-3 for everyone else
- faction_name: only when clearly affiliated with one of the factions listed above — omit otherwise
- Keep description and goals SHORT (one sentence / one short phrase) — this is a wiki stub, not a character sheet
- voice: ${VOICE_BRIEF}. Every one of them must sound different from the rest.${loreDigest ? ' A canon character sounds the way they do in the source.' : ''}
- secret: give one to about half of them. Something specific that a player could find out, never hinted at in the description or goals, which players can read. At least one should be shared by exactly two people in this list. At most one should be a hidden identity. Omit it for the rest

Rules for locations:
- ${loreDigest ? '2-4 notable places, drawn from the canon lore by name wherever it names any (capitals, strongholds, landmarks); invent only to fill gaps' : '2-3 notable places already part of this world'}
- owner_faction_name: only when a faction from the list above clearly controls it — omit otherwise
- Keep description SHORT (one sentence) — this is a wiki stub, not a gazetteer entry`

  try {
    const result = await callChatCompletion({
      apiKey,
      model: AI_MODELS.EFFICIENT,
      systemPrompt: 'You design tabletop RPG onboarding content in JSON. You follow structural rules exactly.',
      userPrompt: prompt,
      temperature: 0.9,
      // Archetypes are the heaviest item (gear/tie/backstory prompts x4)
      // — npcs/locations add a bounded amount on top. Canon-grounded
      // generation gets more headroom since named individuals/places
      // pulled from real lore run longer than invented ones. Raised from
      // 2600 alongside loreDigest.ts's 3x digest-budget increase, so the
      // extra grounding can surface more named NPCs/locations, not just
      // richer flavor on the same count.
      //
      // 2000 truncated every no-lore answer on the current model, which
      // measures 2700-2900 tokens; the parse then failed and the world
      // started with no archetypes, NPCs or locations.
      maxTokens: loreDigest ? 8000 : 6000,
      jsonMode: true,
    })

    if (!result.ok) {
      console.error('World extras generation API error:', result.status)
      return null
    }

    const raw = JSON.parse(result.content)

    const validCapabilityKeys = new Set(capabilities.filter(c => !c.isSecret).map(c => slugifyCapabilityKey(c.name)))
    const factionNames = new Set(factions.map(f => f.name.toLowerCase()))

    const archetypes: GeneratedArchetype[] = []
    if (Array.isArray(raw.archetypes)) {
      for (const a of raw.archetypes.slice(0, 5)) {
        const archetype = readArchetype(a, validCapabilityKeys, factionNames, statLabels)
        if (archetype) archetypes.push(archetype)
      }
    }

    let corruptionTheme: CorruptionTheme | null = null
    const ct = raw.corruption_theme
    if (ct && typeof ct === 'object' && ct.name && ct.description && Array.isArray(ct.stages) && ct.stages.length > 0) {
      corruptionTheme = {
        name: String(ct.name),
        description: String(ct.description),
        stages: ct.stages.map(String).slice(0, MAX_CORRUPTION),
        bargainGuidance: ct.bargain_guidance ? String(ct.bargain_guidance) : undefined,
      }
    }

    // parseHarmTheme is all-or-nothing on purpose: a half-filled theme that
    // reads as "set" but renders nothing produces a track named one thing on
    // the sheet and another in the snapshot modal.
    const ht = raw.harm_theme
    const harmTheme = parseHarmTheme(
      ht && typeof ht === 'object'
        ? {
            name: ht.name,
            description: ht.description,
            states: ht.states && typeof ht.states === 'object'
              ? { fine: ht.states.fine, impaired: ht.states.impaired, takenOut: ht.states.taken_out }
              : undefined,
          }
        : null
    )

    // Same closed-shape discipline as worldRules: the model names and orders
    // the rungs, it does not invent a kind of progression. parseAdvancementTrack
    // returns null for anything it cannot render honestly.
    const readTrack = parseAdvancementTrack(raw.advancement_track)
    const advancementTrack = readTrack && withKnownTakes(readTrack, capabilities.filter((c) => !c.isSecret).map((c) => c.domain))
    // `raw.advancement_track` is `undefined` when the key never arrived, which
    // is NOT the same as the explicit null the prompt asks for.
    const advancementTrackOutcome = classifyAdvancementTrack(
      'advancement_track' in raw ? raw.advancement_track : undefined,
      advancementTrack
    )
    if (advancementTrackOutcome === 'unusable') {
      console.warn(
        '⚠️ World extras: advancement_track came back missing or unusable — this is a generation ' +
          'failure, not a universe without ranks. Retrying the call may produce one.'
      )
    }

    // Dedupe by case-insensitive name WITHIN this response, not just
    // against what's already in the DB (that dedup happens later, at the
    // call site) — the model can and does name the same notable place
    // twice across a rich lore digest (e.g. "Whiterun" mentioned in
    // several sampled entries). Location has a real DB unique constraint
    // on (campaignId, name); two same-named locations in one response
    // meant the second create() threw and crashed the whole call — inside
    // the campaign-creation transaction at creation time, that took the
    // entire campaign create down with it, not just the location.
    const npcs: GeneratedNPC[] = []
    const seenNpcNames = new Set<string>()
    if (Array.isArray(raw.npcs)) {
      for (const n of raw.npcs) {
        if (!n?.name) continue
        const key = String(n.name).toLowerCase()
        if (seenNpcNames.has(key)) continue
        seenNpcNames.add(key)
        npcs.push({
          name: String(n.name),
          description: String(n.description || ''),
          pronouns: n.pronouns ? String(n.pronouns) : undefined,
          importance: Math.max(1, Math.min(5, Number(n.importance) || 2)),
          goals: n.goals ? String(n.goals) : undefined,
          voice: tidyVoice(n.voice) ?? undefined,
          factionName: n.faction_name ? String(n.faction_name) : undefined,
          secret: n.secret?.content
            ? {
                content: String(n.secret.content),
                trueIdentity: n.secret.true_identity ? String(n.secret.true_identity) : undefined,
                sharedWith: Array.isArray(n.secret.shared_with) ? n.secret.shared_with.map(String) : [],
              }
            : undefined,
        })
      }
    }

    const locations: GeneratedLocation[] = []
    const seenLocationNames = new Set<string>()
    if (Array.isArray(raw.locations)) {
      for (const l of raw.locations) {
        if (!l?.name) continue
        const key = String(l.name).toLowerCase()
        if (seenLocationNames.has(key)) continue
        seenLocationNames.add(key)
        locations.push({
          name: String(l.name),
          description: String(l.description || ''),
          locationType: l.location_type ? String(l.location_type) : undefined,
          ownerFactionName: l.owner_faction_name ? String(l.owner_faction_name) : undefined,
        })
      }
    }

    console.log(`✅ World extras: ${archetypes.length} archetypes, corruption theme: ${corruptionTheme ? corruptionTheme.name : 'none (universe has no such concept)'}, harm theme: ${harmTheme ? harmTheme.name : 'default wording'}, advancement: ${advancementTrack ? `${advancementTrack.tiers.length} tiers / ${advancementTrack.slotGroups.length} slot groups` : advancementTrackOutcome}, ${npcs.length} NPCs, ${locations.length} locations`)
    return { archetypes, corruptionTheme, harmTheme, advancementTrack, advancementTrackOutcome, npcs, locations }
  } catch (err) {
    console.error('World extras generation failed (archetypes/corruption/npcs/locations skipped):', err)
    return null
  }
}
