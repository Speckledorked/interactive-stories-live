// src/lib/downtime/ai-downtime-service.ts

import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { AI_MODELS } from '@/lib/ai/models'
import { parseDowntimeRewards, applyDowntimeRewards } from './downtimeRewards'
import { applyCapabilityChanges, CapabilityChange } from '@/lib/game/capabilities'
import { applyDebtChanges } from '@/lib/game/debts'
import { decideDowntimeDayEvent, decideDowntimeOutcomeCategory, describeOutcomeConstraint, DowntimeEventOutcome } from './downtimeEventOutcome'
import { isUniqueConstraintViolation } from '@/lib/game/worldUpdaters/uniqueConstraintGuard'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { recordAICost, estimateTokenCount } from '@/lib/ai/cost-tracker'
import { NO_PERSONIFICATION_RULE } from '@/lib/ai/proseRules'
import { chatApiKey } from '@/lib/ai/provider'
import { simTurn } from '@/lib/game/turnClock'
import { describeFindable, findableSecrets, keepFound, parseFound, type Findable } from './downtimeSecrets'
import { riskHere, surroundings, type Surroundings } from './surroundings'

// What a downtime activity actually costs — not always gold. The AI picks
// whichever of these genuinely fit the described activity (any subset, or
// none); each present one is mechanically charged in createDynamicActivity,
// not just displayed as flavor text.
export interface DowntimeCosts {
  gold?: number // 0/absent if none
  items?: Array<{ name: string; quantity: number }> // materials consumed from Character.inventory
  favor?: { counterparty_name: string; counterparty_type: 'npc' | 'faction'; description: string } | null // incurs a Debt owed BY the character
  requiresQuest?: { name: string; description: string; givenBy?: string | null } | null // spawns a real, tracked Quest
}

/** Something the player should be told in these words. */
export class DowntimeError extends Error {}

const HOURS = 24
/** Days one undertaking can take. The rest of a long one is another. */
const LONGEST = 30
/** However long the calendar jumped, only so much of it is told. */
const MOST_TOLD = 2
const NOWHERE: Surroundings = { lines: [], strain: 0 }

const around = (here: Surroundings) => (here.lines.length > 0 ? `\nWHAT IS GOING ON AROUND THEM:\n${here.lines.map((l) => `- ${l}`).join('\n')}\n` : '')

async function ask(campaignId: string | null, requestType: string, userPrompt: string, temperature: number, maxTokens: number): Promise<any> {
  const startTime = Date.now()
  const systemPrompt = `You are MythOS, running what happens to a character between the scenes of a tabletop story. JSON only.\n${NO_PERSONIFICATION_RULE}`
  const result = await callChatCompletion({
    apiKey: chatApiKey() ?? '', model: AI_MODELS.EFFICIENT, systemPrompt, userPrompt, temperature, maxTokens, jsonMode: true,
  })
  if (!result.ok) throw new Error(`${requestType} failed: ${result.status}`)
  if (campaignId) await recordAICost({
    campaignId, model: AI_MODELS.EFFICIENT, requestType,
    inputTokens: result.usage.prompt_tokens || estimateTokenCount(systemPrompt + userPrompt),
    outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
    responseTimeMs: Date.now() - startTime, success: true,
  }).catch(console.error)
  return JSON.parse(result.content)
}

/** Pure. Days that always have something to tell: the first, the middle of a long stretch, and near the end of a longer one. */
export function isTelling(day: number, estimatedDays: number): boolean {
  return day === 1
    || (estimatedDays > 7 && day === Math.floor(estimatedDays / 2))
    || (estimatedDays > 14 && day === Math.floor(estimatedDays * 0.8))
}

/** Pure. What there is to tell of a stretch of days, and how far it moved the end: a setback costs a day, a lucky break saves one. */
export function whatHappens(activity: { id: string; estimatedDays: number; riskLevel: string | null }, from: number, to: number, strain: number, told: ReadonlySet<number> = new Set()) {
  const risk = riskHere(activity.riskLevel, strain)
  const days: Array<{ day: number; outcome: DowntimeEventOutcome }> = []
  for (let day = to; day > from && days.length < MOST_TOLD; day--) {
    if (told.has(day)) continue
    const outcome = isTelling(day, activity.estimatedDays)
      ? decideDowntimeOutcomeCategory(activity.id, day, risk)
      : decideDowntimeDayEvent(activity.id, day, risk).outcome
    if (outcome) days.unshift({ day, outcome })
  }
  const moved = days.reduce((sum, d) => sum + (d.outcome === 'setback' ? 1 : d.outcome === 'opportunity' ? -1 : 0), 0)
  return { days, estimatedDays: Math.max(1, days.at(-1)?.day ?? 1, activity.estimatedDays + moved) }
}

export class AIDrivenDowntimeService {

  // Interpret any player downtime description using AI
  static async interpretDowntimeActivity(
    characterId: string,
    playerDescription: string,
    campaignContext?: any
  ) {
    try {
      const character = await prisma.character.findUnique({
        where: { id: characterId },
        include: {
          campaign: true,
          user: true
        }
      })

      if (!character) {
        throw new Error('Character not found')
      }

      const resources = (character.resources as any) || {}
      const gold = resources.gold || 0
      const inventory = (character.inventory as any)?.items || []
      const here = await surroundings(character).catch(() => NOWHERE)
      const inventoryText = inventory.length > 0
        ? inventory.map((i: any) => `${i.name}${i.quantity ? ` x${i.quantity}` : ''}`).join(', ')
        : 'Nothing notable'

      const prompt = `As MythOS, interpret this player's downtime activity request:

Player Description: "${playerDescription}"

Character Context:
- Name: ${character.name}
- Background: ${character.backstory || 'Unknown'}
- Current Location: ${character.currentLocation || campaignContext?.currentLocation || 'Campaign setting'}
- Available Gold: ${gold}
- Inventory: ${inventoryText}

Campaign Context:
- Setting: ${character.campaign.universe || character.campaign.description?.slice(0, 100) || 'Fantasy'}
- Current State: ${campaignContext?.currentState || 'Between adventures'}
- Recent Events: ${campaignContext?.recentEvents || 'None specified'}
${around(here)}
It takes as long as it would really take, on the world's own calendar, and what is going on around them counts: it can make this slower, dearer, riskier, against the law, or impossible here.

Analyze this request and return a JSON object with:
{
  "summary": "What they are doing, in under 12 words, starting with the verb: Learning to forge a blade from the town smith",
  "estimatedDuration": number (days, 1-30: the shortest honest time for one real piece of it. Something that takes months is done a stretch at a time, so pick the first stretch and say so in summary),
  "costs": {
    "gold": number (0 if this costs no money),
    "items": [{"name": "existing inventory item name", "quantity": number}] (materials/components CONSUMED from the character's own inventory listed above — only ever items they actually have; empty array if none consumed),
    "favor": {"counterparty_name": "an NPC or faction name", "counterparty_type": "npc"|"faction", "description": "what favor is being spent"} or null (set this when the cost is political/social — pulling strings, calling in a favor, using up goodwill with someone specific. This makes the character owe them one; null if no favor is spent),
    "requiresQuest": {"name": "short quest name", "description": "what the character must go do", "givenBy": "who tasked them, or null"} or null (set this ONLY when the activity cannot be resolved by downtime narration alone and genuinely requires the party to go undertake something in a real scene later — e.g. "forge a masterwork blade" needs rare ore fetched first. This spawns a tracked quest; null for anything downtime alone can resolve)
  },
  "requirements": ["what", "needs", "to", "happen", "first"],
  "skillsInvolved": ["relevant", "character", "skills"],
  "riskLevel": "low|medium|high",
  "potentialOutcomes": ["possible", "positive", "results"],
  "potentialComplications": ["possible", "negative", "results"],
  "isViable": boolean (can this actually be done?),
  "aiNotes": "If it cannot be done: why not and what they could do instead, in one or two plain sentences to the player. Otherwise empty"
}

Costs are almost never just gold — pick whichever of gold/items/favor/requiresQuest actually fit what the character described, including several at once or none at all. A quiet afternoon of rest costs nothing. Training with a mentor might cost a favor instead of coin. Crafting consumes materials. Only charge what the fiction actually justifies.

Make the interpretation:
1. Realistic for the character's level and resources
2. Appropriate for the campaign setting
3. Engaging and meaningful for character development
4. Flexible enough to allow player agency

If the request seems impossible, suggest a viable alternative.`

      const interpretation = await ask(character.campaignId, 'downtime_start', prompt, 0.6, 1500)

      if (!interpretation.isViable) {
        return {
          success: false,
          suggestion: interpretation.aiNotes,
          interpretation
        }
      }

      return {
        success: true,
        interpretation
      }
    } catch (error) {
      console.error('Error interpreting downtime activity:', error)
      
      // Fallback interpretation
      return {
        success: true,
        interpretation: {
          summary: `Attempt to: ${playerDescription}`,
          estimatedDuration: 7,
          costs: { gold: 0, items: [], favor: null, requiresQuest: null } as DowntimeCosts,
          requirements: ["Determine feasibility"],
          skillsInvolved: ["General"],
          riskLevel: 'medium',
          potentialOutcomes: ["Learn something new", "Make progress"],
          potentialComplications: ["Unexpected challenges"],
          isViable: true,
          aiNotes: ""
        }
      }
    }
  }

  // Create a downtime activity from player description
  static async createDynamicActivity(
    characterId: string,
    playerDescription: string,
    campaignContext?: any,
    /** Give up what they are doing now for this. */
    instead = false
  ) {
    // #211: at most one ACTIVE downtime activity per character — without
    // this, a player could stack unlimited concurrent activities, each
    // independently completing and granting its own rewards. Checked before
    // the AI interpretation call so a rejection doesn't spend it needlessly.
    // A real partial unique index (see the migration) backstops the race
    // between two concurrent requests both passing this check.
    const existingActive = await prisma.downtimeActivity.findFirst({
      where: { characterId, status: 'ACTIVE' },
      select: { id: true, summary: true },
    })
    if (existingActive && !instead) {
      throw new DowntimeError(`You already have an active downtime activity in progress: "${existingActive.summary}". Finish it, or give it up, before starting another.`)
    }

    const interpretationResult = await this.interpretDowntimeActivity(
      characterId,
      playerDescription,
      campaignContext
    )

    if (!interpretationResult.success) {
      throw new DowntimeError(interpretationResult.suggestion || 'That cannot be done here and now. Try something else.')
    }

    const interpretation = interpretationResult.interpretation
    const costs: DowntimeCosts = interpretation.costs || {}

    // Charge whatever the activity actually costs, now, at commitment — the
    // UI shows these as real costs, not flavor text. Rejects (before
    // touching anything) if gold or items are unaffordable; favor and
    // requiresQuest are never "unaffordable" — they're forward-looking
    // obligations, not resources that run out.
    const { extraRequirements, linkedQuestId, campaignId } = await this.chargeDowntimeCosts(characterId, costs, interpretation.summary)
    if (existingActive) await prisma.downtimeActivity.updateMany({ where: { characterId, status: 'ACTIVE' }, data: { status: 'CANCELLED' } })
    const clock = await prisma.worldMeta.findUnique({ where: { campaignId }, select: { totalElapsedGameHours: true } })

    // Create the activity using the correct schema fields. The DB-level
    // partial unique index (see migration) is the backstop for a race
    // between two concurrent requests both passing the pre-check above —
    // narrow, but the costs above are already charged by the time this
    // runs, so a caught violation here surfaces a clear message rather
    // than a raw constraint error, even though it can't un-charge them.
    let activity
    try {
      activity = await prisma.downtimeActivity.create({
        data: {
          characterId,
          summary: interpretation.summary,
          description: playerDescription, // Store original player intent
          estimatedDays: Math.min(LONGEST, Math.max(1, Math.round(Number(interpretation.estimatedDuration)) || 7)),
          currentDay: 0,
          startedAtHours: clock?.totalElapsedGameHours ?? null,
          costs: costs as any,
          requirements: [...(interpretation.requirements ?? []), ...extraRequirements],
          skillsInvolved: interpretation.skillsInvolved ?? [],
          riskLevel: interpretation.riskLevel,
          linkedQuestId,
          outcomes: {
            potentialOutcomes: interpretation.potentialOutcomes,
            aiInterpretation: interpretation
          },
          status: 'ACTIVE'
        }
      })
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw new DowntimeError('Another activity was started for this character at the same moment — you already have an active downtime activity in progress.')
      }
      throw error
    }

    return activity
  }

  // Checks affordability and charges every cost type an activity carries.
  // All-or-nothing: gold/item affordability is checked before anything is
  // mutated, so a shortfall on either never leaves a partial charge behind.
  private static async chargeDowntimeCosts(
    characterId: string,
    costs: DowntimeCosts,
    activitySummary: string
  ): Promise<{ extraRequirements: string[]; linkedQuestId: string | null; campaignId: string }> {
    const goldCost = costs.gold || 0
    const itemCosts = costs.items || []

    const character = await prisma.character.findUnique({
      where: { id: characterId },
      select: { name: true, campaignId: true, resources: true, inventory: true },
    })
    if (!character) throw new Error('Character not found')

    const currentResources: any = (character.resources as any) || {}
    const currentGold = currentResources.gold || 0
    if (goldCost > 0 && currentGold < goldCost) {
      throw new DowntimeError(`Not enough gold for this activity (needs ${goldCost}, have ${currentGold})`)
    }

    const currentInventory: any = (character.inventory as any) || { items: [] }
    const items: any[] = currentInventory.items || []
    for (const need of itemCosts) {
      const have = items.find((i: any) => i.name?.toLowerCase() === need.name.toLowerCase())
      if (!have || (have.quantity ?? 1) < need.quantity) {
        throw new DowntimeError(`Not enough ${need.name} for this activity (needs ${need.quantity}, have ${have?.quantity ?? 0})`)
      }
    }

    if (goldCost > 0 || itemCosts.length > 0) {
      for (const need of itemCosts) {
        const item = items.find((i: any) => i.name?.toLowerCase() === need.name.toLowerCase())
        item.quantity = (item.quantity ?? 1) - need.quantity
      }
      const remainingItems = items.filter((i: any) => (i.quantity ?? 1) > 0)

      await prisma.character.update({
        where: { id: characterId },
        data: {
          ...(goldCost > 0 ? { resources: { ...currentResources, gold: currentGold - goldCost } } : {}),
          ...(itemCosts.length > 0 ? { inventory: { ...currentInventory, items: remainingItems } } : {}),
        },
      })
    }

    const extraRequirements: string[] = []
    let linkedQuestId: string | null = null

    if (costs.favor) {
      const worldMeta = await prisma.worldMeta.findUnique({
        where: { campaignId: character.campaignId },
        select: { currentTurnNumber: true },
      })
      await applyDebtChanges(
        prisma,
        // Only ever a new debt, which moves nobody.
        { campaignId: character.campaignId, character: { id: characterId, name: character.name }, relationships: {} },
        [{
          counterparty_name: costs.favor.counterparty_name,
          counterparty_type: costs.favor.counterparty_type,
          direction: 'owed_by_character',
          action: 'incur',
          description: costs.favor.description,
          reason: `Cost of downtime activity: ${activitySummary}`,
        }],
        worldMeta?.currentTurnNumber ?? 0,
        0
      )
      extraRequirements.push(`Owes ${costs.favor.counterparty_name} a favor: ${costs.favor.description}`)
    }

    if (costs.requiresQuest) {
      // #400: Quest.name has a real case-insensitive DB constraint, and
      // this name is AI-authored — so a downtime activity naming a quest
      // that already exists threw a raw P2002 out of the whole downtime
      // resolution. Reuse the existing quest instead: the fiction asked
      // for that quest to be a requirement, and it already is one.
      let quest
      try {
        quest = await prisma.quest.create({
          data: {
            campaignId: character.campaignId,
            name: costs.requiresQuest.name,
            description: costs.requiresQuest.description,
            givenBy: costs.requiresQuest.givenBy || null,
            status: 'ACTIVE',
          },
        })
      } catch (error) {
        if (!isUniqueConstraintViolation(error)) throw error
        quest = await prisma.quest.findFirst({
          where: { campaignId: character.campaignId, name: { equals: costs.requiresQuest.name, mode: 'insensitive' } },
        })
        if (!quest) throw error
        console.warn(`  ⚠️ downtime named an existing quest "${costs.requiresQuest.name}" as a requirement — linking to it rather than creating a duplicate`)
      }
      linkedQuestId = quest.id
      extraRequirements.push(`Requires completing the quest: "${costs.requiresQuest.name}"`)
    }

    return { extraRequirements, linkedQuestId, campaignId: character.campaignId }
  }

  // Tell one day of it. The outcome is settled before this is called
  // (whatHappens): the dice decide how well, the storyteller how.
  static async generateDynamicEvent(
    activity: { id: string; summary: string; description: string; estimatedDays: number; events: Array<{ dayNumber: number; eventText: string; response: string | null; outcome: string | null }> },
    day: number,
    outcome: DowntimeEventOutcome,
    character: { name: string; campaignId: string },
    here: Surroundings
  ) {
    try {
      const before = activity.events.filter((e) => e.dayNumber < day).slice(-3)
      const said = await ask(character.campaignId, 'downtime_day', `${character.name} is spending their days on this: ${activity.summary}
What the player asked for: "${activity.description}"
It is day ${day} of about ${activity.estimatedDays}.
${around(here)}${before.length > 0 ? `\nSO FAR:\n${before.map((e) => `- Day ${e.dayNumber}: ${e.eventText}${e.response ? ` They answered: "${e.response}" ${e.outcome ?? ''}` : ''}`).join('\n')}\n` : ''}
${describeOutcomeConstraint(outcome)}${outcome === 'setback' ? ' It costs them a day.' : outcome === 'opportunity' ? ' It saves them a day.' : ''}

Write what happened that day in ${outcome === 'smooth' ? '1 or 2' : '2 to 4'} plain sentences, to the player as "you". Something is different at the end of it from every day before: a step further, a new thing learned, seen or said. Do not open with the day, the hour or the weather, and do not repeat what was told before. It comes out of the work itself or out of what is going on around them, and names real people and places from above where they fit. Follow on from what has happened so far. Never decide what they say, feel or choose. Do not finish the work, and give nothing that is not already theirs.
Only when somebody or something truly needs an answer from them, end on the moment they must answer, without listing options, and set "needs_answer".

Return {"text": "...", "needs_answer": false}`, 0.7, 800)
      if (typeof said?.text !== 'string' || !said.text.trim()) throw new Error('A downtime day came back empty')
      return await prisma.downtimeEvent.create({
        data: {
          activityId: activity.id, dayNumber: day, eventText: said.text.trim(),
          choices: said.needs_answer === true ? { asked: true } : undefined, outcomeCategory: outcome,
        },
      })
    } catch (error) {
      // A day nobody can tell of is a quiet one.
      console.error('Error telling a day of downtime:', error)
      return null
    }
  }

  // Process player response to dynamic events
  static async respondToDynamicEvent(
    eventId: string,
    playerResponse: string,
    campaignContext?: any
  ) {
    const event = await prisma.downtimeEvent.findUnique({
      where: { id: eventId },
      include: {
        activity: true
      }
    })

    if (!event) {
      throw new Error('Event not found')
    }
    if (event.respondedAt || event.activity.status !== 'ACTIVE') {
      throw new DowntimeError('That moment has passed.')
    }
    const character = await prisma.character.findUnique({
      where: { id: event.activity.characterId }, select: { id: true, name: true, campaignId: true, locationId: true },
    })
    const here = character ? await surroundings(character).catch(() => NOWHERE) : NOWHERE

    const prompt = `${character?.name ?? 'A character'} is spending their days on this: ${event.activity.summary}
On day ${event.dayNumber}: ${event.eventText}
${around(here)}
The player answers: "${playerResponse}"

Write what comes of it in 2 to 4 plain sentences, to the player as "you". It does what they said and no more, with a consequence that fits. Do not finish the work, hand them money or goods, or ask them anything else.

Return {"text": "..."}`

    try {
      const said = await ask(character?.campaignId ?? null, 'downtime_answer', prompt, 0.7, 800)
      if (typeof said?.text !== 'string' || !said.text.trim()) throw new Error('An answer came back empty')
      const aiResponse: string = said.text.trim()

      // Update event with player response and outcome
      await prisma.downtimeEvent.update({
        where: { id: eventId },
        data: {
          response: playerResponse,
          outcome: aiResponse,
          respondedAt: new Date()
        }
      })

      return {
        playerResponse,
        aiResponse,
        event
      }
    } catch (error) {
      console.error('Error answering a downtime moment:', error)
      // Left open, so what they wrote can be sent again.
      throw new DowntimeError('That did not go through. Try again in a moment.')
    }
  }

  // Bring everything somebody is doing up to the world's clock.
  static async passTime(characterId: string, nowHours: number) {
    // #312/#327: DowntimeActivity has no relation field to Character (just
    // a plain characterId scalar, no @relation — see schema.prisma), so
    // this can't be expressed as a nested `character: { isAlive: true }`
    // filter the way the tick pipeline's isAlive-gated queries can.
    // Defense in depth at the service layer regardless of what the calling
    // route already checked — a character who died elsewhere in the
    // campaign after starting a multi-day activity should not have it
    // silently keep advancing and paying out.
    const character = await prisma.character.findUnique({
      where: { id: characterId }, select: { id: true, name: true, campaignId: true, locationId: true, isAlive: true },
    })
    if (!character?.isAlive) return []

    const activeActivities = await prisma.downtimeActivity.findMany({
      where: {
        characterId,
        status: 'ACTIVE'
      },
      include: {
        events: { orderBy: { dayNumber: 'asc' } }
      }
    })

    const results: Array<{ activityId: string; activityName: string; day?: number; event?: { eventText: string; choices: unknown }; completed?: boolean; outcomes?: any }> = []

    // #305: retry any already-COMPLETED activity whose outcome generation
    // failed last time (AI outage/malformed response) — this is the only
    // path back in, since the ACTIVE-only query above never sees a
    // COMPLETED row again.
    const failedOutcomeActivities = await prisma.downtimeActivity.findMany({
      where: { characterId, status: 'COMPLETED', outcomeGenerationFailedAt: { not: null } },
    })
    for (const activity of failedOutcomeActivities) {
      // #474: the same defect class #304 fixed on the completion path,
      // still open on this one. Two concurrent advances (double-click, two
      // open tabs, a client retry) could both select this row and both run
      // generateDynamicOutcomes, double-applying its gold, items and skill
      // XP. A plain findMany followed by a for-loop is not a claim.
      //
      // Claimed exactly the way #304 claims the ACTIVE -> COMPLETED
      // transition: an updateMany scoped to the state this call actually
      // read, with the affected-row count deciding who won. Clearing the
      // flag IS the claim — it is the same field the WHERE above selected
      // on, so the loser's updateMany matches nothing and it skips.
      //
      // A crash between this claim and a successful generation leaves the
      // row COMPLETED with no failure flag and no rewards, which is the
      // direction to fail in: a lost retry is recoverable by hand, a
      // double-applied reward is not detectable at all.
      const claim = await prisma.downtimeActivity.updateMany({
        where: { id: activity.id, outcomeGenerationFailedAt: { not: null } },
        data: { outcomeGenerationFailedAt: null },
      })
      if (claim.count === 0) {
        console.warn(`  ⚠️ downtime retry "${activity.summary}": claimed by a concurrent request — skipping duplicate reward application`)
        continue
      }

      const outcomes = await this.generateDynamicOutcomes(activity.id)
      results.push({
        activityId: activity.id,
        activityName: activity.summary,
        completed: true,
        outcomes
      })
    }

    const here = activeActivities.length > 0 ? await surroundings(character).catch(() => NOWHERE) : NOWHERE
    for (const activity of activeActivities) {
      // One already under way when downtime began to keep the world's time
      // carries on from the day it had reached.
      const startedAtHours = activity.startedAtHours ?? nowHours - activity.currentDay * HOURS
      if (activity.startedAtHours === null) {
        await prisma.downtimeActivity.updateMany({ where: { id: activity.id, startedAtHours: null }, data: { startedAtHours } })
      }
      const daysIn = Math.max(activity.currentDay, Math.floor((nowHours - startedAtHours) / HOURS))
      const told = new Set(activity.events.map((e) => e.dayNumber))
      const tell = async (days: Array<{ day: number; outcome: DowntimeEventOutcome }>) => {
        for (const { day, outcome } of days) {
          const event = await this.generateDynamicEvent(activity, day, outcome, character, here)
          if (event) {
            activity.events.push(event)
            results.push({ activityId: activity.id, activityName: activity.summary, day, event })
          }
        }
      }

      // costs.requiresQuest (see ai-downtime-service.ts's DowntimeCosts)
      // spawned a real, linked Quest — the activity can't actually finish
      // until that quest resolves, however many days pass. A failed/
      // abandoned quest fails the activity outright rather than leaving it
      // stalled forever with no way to close it.
      if (activity.linkedQuestId) {
        const quest = await prisma.quest.findUnique({
          where: { id: activity.linkedQuestId },
          select: { status: true, name: true },
        })
        if (quest && (quest.status === 'FAILED' || quest.status === 'ABANDONED')) {
          await prisma.downtimeActivity.update({
            where: { id: activity.id },
            data: { status: 'FAILED', completedAt: new Date(), finishedAtHours: nowHours, finalOutcome: `It came to nothing: "${quest.name}" was not done.` },
          })
          results.push({
            activityId: activity.id,
            activityName: activity.summary,
            completed: true,
            outcomes: { primaryOutcome: `It came to nothing: "${quest.name}" was not done.` },
          })
          continue
        }
        if (quest && quest.status === 'ACTIVE') {
          // Blocked on the quest: let days (and their events) still pass,
          // but never let the activity actually cross the finish line.
          const blockedDay = Math.max(activity.currentDay, Math.min(daysIn, activity.estimatedDays - 1))
          if (blockedDay === activity.currentDay) continue
          const { count } = await prisma.downtimeActivity.updateMany({
            where: { id: activity.id, status: 'ACTIVE', currentDay: activity.currentDay },
            data: { currentDay: blockedDay },
          })
          if (count > 0) await tell(whatHappens(activity, activity.currentDay, blockedDay, here.strain, told).days)
          continue
        }
        // quest.status === 'COMPLETED' (or the quest was somehow deleted)
        // falls through to normal progress/completion below.
      }

      const { days, estimatedDays } = whatHappens(activity, activity.currentDay, Math.min(daysIn, activity.estimatedDays), here.strain, told)
      const newCurrentDay = Math.min(daysIn, estimatedDays)
      const willComplete = newCurrentDay >= estimatedDays
      if (newCurrentDay === activity.currentDay && !willComplete) continue

      // #304: two passes over the same days (a scene and the daily sweep)
      // would tell them twice and, at the end, pay out twice. The write is
      // scoped to what this one read, and the affected-row count decides.
      const { count } = await prisma.downtimeActivity.updateMany({
        where: { id: activity.id, status: 'ACTIVE', currentDay: activity.currentDay },
        data: {
          currentDay: newCurrentDay, estimatedDays,
          ...(willComplete ? { status: 'COMPLETED' as const, completedAt: new Date(), finishedAtHours: startedAtHours + newCurrentDay * HOURS } : {}),
        },
      })
      if (count === 0) {
        console.warn(`  ⚠️ downtime activity "${activity.summary}": these days were passed by a concurrent run`)
        continue
      }
      await tell(days)

      if (willComplete) {
        const aiInterpretation = (activity.outcomes as any)?.aiInterpretation || {}
        const outcomes = await this.generateDynamicOutcomes(activity.id, here)

        // Deliberate practice is the fast lane for capability growth: a
        // completed activity whose skillsInvolved name an UNLOCKED
        // capability applies one training-channel gain to it (2x scene
        // gain, still arc-capped). Names that match nothing are skipped by
        // the writer — vague skill strings must not spawn junk nodes.
        const skills: string[] = aiInterpretation.skillsInvolved || []
        if (skills.length > 0) {
          try {
            const trainingLog = await this.applyTrainingGains(characterId, skills)
            for (const line of trainingLog) {
              console.log(`  📖 Training (${activity.summary}) — ${line}`)
            }
          } catch (error) {
            console.error('Failed to apply downtime training gains (non-critical):', error)
          }
        }

        results.push({
          activityId: activity.id,
          activityName: activity.summary,
          completed: true,
          outcomes
        })
      }
    }

    return results
  }

  // Training-channel capability growth from a completed downtime activity.
  // Matches skill names against the character's UNLOCKED capabilities only
  // — downtime can sharpen what you have, but unlocking something new has
  // to happen in the fiction (a scene), not in a progress bar.
  private static async applyTrainingGains(characterId: string, skills: string[]): Promise<string[]> {
    const character = await prisma.character.findUnique({
      where: { id: characterId },
      select: { campaignId: true }
    })
    if (!character) return []

    const worldMeta = await prisma.worldMeta.findUnique({
      where: { campaignId: character.campaignId },
      select: { currentTurnNumber: true }
    })
    const currentTurn = worldMeta?.currentTurnNumber ?? 0

    const changes: CapabilityChange[] = skills.map(skill => ({
      capability_key: skill,
      change: 'progress' as const,
      reason: 'Deliberate practice during downtime'
    }))

    return applyCapabilityChanges(
      prisma,
      character.campaignId,
      characterId,
      changes,
      currentTurn,
      'training'
    )
  }

  // What came of it, from what they set out to do and how the days went
  static async generateDynamicOutcomes(activityId: string, there?: Surroundings) {
    try {
      const activity = await prisma.downtimeActivity.findUnique({
        where: { id: activityId },
        include: {
          events: { orderBy: { dayNumber: 'asc' } }
        }
      })

      if (!activity) return null

      // DowntimeActivity has no campaignId of its own — reward application
      // (standing changes especially) is campaign-scoped, so resolve it
      // through the owning character.
      const owner = await prisma.character.findUnique({
        where: { id: activity.characterId },
        select: { id: true, name: true, campaignId: true, locationId: true }
      })
      const here = there ?? (owner ? await surroundings(owner).catch(() => NOWHERE) : NOWHERE)
      const events = activity.events.filter((e) => e.dayNumber <= activity.currentDay)
      const offered: Findable[] = owner
        ? await findableSecrets(owner, [activity.summary, activity.description, ...events.map((e) => e.eventText)].join(' ')).catch(() => [])
        : []

      const prompt = `${owner?.name ?? 'A character'} has finished what they were spending their days on: ${activity.summary}
What the player asked for: "${activity.description}"
It took ${activity.estimatedDays} days, and called for: ${activity.skillsInvolved.join(', ') || 'nothing special'}.
${around(here)}
HOW IT WENT:
${events.map((e) => `- Day ${e.dayNumber}${e.outcomeCategory ? ` (${e.outcomeCategory})` : ''}: ${e.eventText}${e.response ? ` They answered: "${e.response}" ${e.outcome ?? ''}` : ''}`).join('\n') || '- Quietly.'}
${offered.length > 0 ? `\nTRUE THINGS PEOPLE HERE ARE HIDING (the player knows none of this, and hears only what the work itself really turned up):\n${describeFindable(offered).map((l) => `- ${l}`).join('\n')}\n` : ''}
What came of it follows from how it went and what is going on around them. Setbacks and trouble mean less came of it, or something else than they wanted.

Return:
{
  "primaryOutcome": "What they got out of it, in one plain sentence. If they found something out, say that they did and never what",
  "materialRewards": { "goldGained": number, "itemsCreated": ["things they made or were given"] },
  "relationships": { "contactsGained": ["names of people they did not know before"], "reputationChanges": ["faction: +/-1 to 2"] },
  "knowledge": { "secretsUncovered": [{"id": "from the list, if it is one of those", "about": "whose secret it is", "secret": "the secret itself", "certain": true, "how": "how they found out"}] },
  "narrative": "What came of it, in 2 to 5 plain sentences to the player as \"you\", saying anything they found out"
}
Most work earns little or nothing beyond itself: leave out whatever did not happen.
Standing moves only with a faction they dealt with directly. secretsUncovered is empty unless they went looking for what somebody is hiding, or a day above plainly put it in front of them. Use one from the list when it is the same thing. A new one must be something a person or faction really is hiding, small, and contradicting nothing above. "certain" is false when all they have is a clue, and then "how" is the clue, and narrative gives the clue and not what it points to. Say nothing anywhere of a secret they did not find.`

      const outcomes = await ask(owner?.campaignId ?? null, 'downtime_outcome', prompt, 0.6, 1500)
      // #305: unlike pc_changes (validateAIResponseWithRepair), this
      // payload had no shape check at all — a response missing the fields
      // this function and its caller actually read (primaryOutcome as the
      // player-facing summary, narrative as finalOutcome) would silently
      // persist a broken/empty completion rather than being treated as
      // the failure it is.
      if (typeof outcomes?.primaryOutcome !== 'string' || typeof outcomes?.narrative !== 'string') {
        throw new Error('Downtime outcome completion returned an unexpected shape')
      }

      // Update activity with outcomes and set final outcome
      await prisma.downtimeActivity.update({
        where: { id: activityId },
        data: {
          // Kept for the training pass and a retry, which both read it.
          outcomes: { ...outcomes, aiInterpretation: (activity.outcomes as any)?.aiInterpretation },
          finalOutcome: outcomes.narrative,
          // Belt and braces since #474: the retry pass now clears this as
          // its claim before calling here, so on that path it is already
          // null. Kept because this function is also reached directly from
          // the completion path, where nothing else guarantees it.
          outcomeGenerationFailedAt: null,
        }
      })

      // Apply what the activity actually earned (#74). This used to be a
      // dead pipe — the payload above was stored and never read, so a
      // downtime narrated as "+2 with the Thieves' Guild and 300 gold"
      // changed nothing on the sheet, even though the entry costs had been
      // charged for real on the way in. Best-effort: a reward-application
      // failure logs and leaves the activity completed rather than failing
      // the whole completion, matching how the rest of this service treats
      // its non-critical steps.
      try {
        if (owner) {
          const rewards = parseDowntimeRewards(outcomes)
          // #211: the arc-rarity item budget (applyGrantBudget) needs the
          // current turn to know what's already been granted this arc —
          // without it, item grants here would silently skip the budget
          // check entirely (see applyDowntimeRewards's own fallback).
          const worldMeta = await prisma.worldMeta.findUnique({
            where: { campaignId: owner.campaignId },
            select: { currentTurnNumber: true, simulationTurn: true },
          })
          // #261: this activity's only possible in-fiction payer — the
          // faction that gave the quest costs.requiresQuest spawned, when
          // one was spawned and it resolved to a real faction giver. Most
          // activities have no linkedQuestId at all, in which case this
          // stays null and gold pays out exactly as it always did.
          let payerFactionId: string | null = null
          if (activity.linkedQuestId) {
            const linkedQuest = await prisma.quest.findUnique({
              where: { id: activity.linkedQuestId },
              select: { givenByFactionId: true },
            })
            payerFactionId = linkedQuest?.givenByFactionId ?? null
          }
          const rewardLog = await prisma.$transaction(async (tx) =>
            applyDowntimeRewards(tx, owner.campaignId, activity.characterId, activity.summary || 'downtime activity', rewards, worldMeta?.currentTurnNumber, payerFactionId)
          )
          for (const line of rewardLog) console.log(`  🎁 ${line}`)
          const found = parseFound(outcomes)
          if (found.length > 0) {
            await prisma.$transaction((tx) => keepFound(tx, owner, found, offered, simTurn(worldMeta?.simulationTurn ?? 0)))
          }
        }
      } catch (rewardError) {
        console.error('⚠️  Failed to apply downtime rewards (non-critical):', rewardError)
      }

      return outcomes
    } catch (error) {
      console.error('Error generating dynamic outcomes:', error)
      // #305: this used to return a fake-success narrative here — the
      // activity was already committed COMPLETED by the caller before
      // this function ever ran, so an AI outage/malformed response meant
      // the player saw "success" while zero gold/items/standing/training
      // were ever applied, permanently (the reward loop only ever
      // touches status: ACTIVE activities, so a COMPLETED one had no path
      // back in). Recorded here instead so it's auditable and retriable —
      // advanceDynamicDowntime retries any activity carrying this flag on
      // the character's next downtime-advance call, and this same
      // function clears it the moment a retry actually succeeds.
      await prisma.downtimeActivity.update({
        where: { id: activityId },
        data: { outcomeGenerationFailedAt: new Date() },
      }).catch((markError) => {
        console.error('Failed to record downtime outcome-generation failure (non-critical):', markError)
      })
      return {
        pending: true,
        primaryOutcome: 'It is done, and what came of it is not yet clear.',
      }
    }
  }

  // Get suggestions based on character and campaign context
  static async getPersonalizedSuggestions(characterId: string, campaignContext?: any): Promise<string[]> {
    const FALLBACK = [
      'Investigate the mysterious artifact we found last session',
      'Visit the local library to research our current quest',
      'Practice your combat skills with the city guards',
      'Build relationships with important NPCs we\'ve met',
      'Explore areas of the city we haven\'t visited yet',
    ]

    try {
      const character = await prisma.character.findUnique({
        where: { id: characterId },
        include: {
          campaign: true,
          capabilities: { include: { capability: true } },
        },
      })
      if (!character) return FALLBACK

      const resources = (character.resources as any) || {}
      const gold = resources.gold || 0

      const { summarizeCapabilities } = await import('@/lib/game/capabilities')
      const capabilitySummary = summarizeCapabilities(character.capabilities as any)
      const knownAbilities = capabilitySummary.known.map(k => `${k.name} (${k.band})`).join(', ') || 'None discovered yet'

      const lastScene = await prisma.scene.findFirst({
        where: { campaignId: character.campaignId, sceneResolutionText: { not: null } },
        orderBy: { sceneNumber: 'desc' },
        select: { sceneResolutionText: true },
      })

      const prompt = `As MythOS, suggest 5 downtime activities specific to this character. Not generic RPG filler — things that follow from who they are and what's actually happened in their story.

Character:
- Name: ${character.name}
- Concept: ${character.description || 'Unknown'}
- Backstory: ${character.backstory || 'Unknown'}
- Personality: ${character.personality || 'Unknown'}
- Goals: ${character.goals || 'Unknown'}
- Current location: ${character.currentLocation || campaignContext?.currentLocation || 'Unknown'}
- Known abilities: ${knownAbilities}
- Gold available: ${gold}

Campaign:
- Setting: ${character.campaign.universe || character.campaign.description?.slice(0, 150) || 'Original setting'}
${lastScene?.sceneResolutionText ? `- What just happened: ${lastScene.sceneResolutionText.slice(0, 500)}` : ''}
${campaignContext?.recentEvents ? `- Recent events: ${campaignContext.recentEvents}` : ''}

Return JSON: { "suggestions": ["activity 1", "activity 2", "activity 3", "activity 4", "activity 5"] }

Each suggestion:
- Written as something the PLAYER would type ("I ...")
- Follows from this specific character's backstory, goals, location, or what just happened — not a generic RPG downtime list
- One concrete sentence, no meta-commentary`

      const parsed = await ask(character.campaignId, 'downtime_ideas', prompt, 0.8, 500)
      const suggestions = Array.isArray(parsed.suggestions)
        ? parsed.suggestions.filter((s: unknown) => typeof s === 'string' && s.trim()).slice(0, 5)
        : []

      return suggestions.length > 0 ? suggestions : FALLBACK
    } catch (error) {
      console.error('Error generating personalized downtime suggestions (falling back):', error)
      return FALLBACK
    }
  }
}

/** The days have passed for everybody in a campaign. Best effort: a day that could not be told is told next time. */
export async function passDowntime(campaignId: string): Promise<void> {
  try {
    const meta = await prisma.worldMeta.findUnique({ where: { campaignId }, select: { totalElapsedGameHours: true } })
    if (!meta) return
    const characters = await prisma.character.findMany({ where: { campaignId, isAlive: true }, select: { id: true, name: true, userId: true }, take: 100 })
    const busy = await prisma.downtimeActivity.findMany({
      where: { characterId: { in: characters.map((c) => c.id) }, OR: [{ status: 'ACTIVE' }, { status: 'COMPLETED', outcomeGenerationFailedAt: { not: null } }] },
      select: { characterId: true }, distinct: ['characterId'], take: 100,
    })
    await Promise.all(characters.filter((c) => busy.some((b) => b.characterId === c.id)).map(async (c) => {
      try {
        const passed = await AIDrivenDowntimeService.passTime(c.id, meta.totalElapsedGameHours)
        const done = passed.find((r) => r.completed && !r.outcomes?.pending)
        const asked = passed.find((r) => (r.event?.choices as { asked?: boolean } | null)?.asked)
        if (!done && !asked) return
        await NotificationService.createNotification({
          type: 'WORLD_EVENT', userId: c.userId, campaignId, priority: 'NORMAL',
          title: done ? `${c.name} has finished` : `${c.name} has something to answer`,
          message: done ? done.outcomes?.primaryOutcome ?? done.activityName : asked!.event!.eventText,
          actionUrl: `/campaigns/${campaignId}/characters/${c.id}`,
        })
      } catch (error) {
        console.error(`⚠️ Could not pass the days for ${c.name} (they wait a turn):`, error)
      }
    }))
  } catch (error) {
    console.error('⚠️ Could not pass the days (non-critical):', error)
  }
}
