// src/lib/game/openingQuest.ts
//
// The first job in a new world, for players who do not know it yet. Somebody
// who lives there asks for something small, and doing it shows them around.
// It is an ordinary quest in every other way: they can turn it down, and
// whoever asked pays or owes them for it.

import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { AI_MODELS } from '@/lib/ai/models'
import { estimateTokenCount, recordAICost } from '@/lib/ai/cost-tracker'
import { chatApiKey } from '@/lib/ai/provider'
import { retrieveRelevantLore } from '@/lib/ai/loreRetrieval'
import { truncateWithEllipsis } from '@/lib/format'
import { rewardFrom, type Asker } from './offers'
import { questObjectiveKey } from './quests'

/** Quest.needKind for it. Not one of offers.ts's: nothing that happened raised it. */
export const OPENING = 'OPENING'

const MOST_PEOPLE = 12
const TEACHES = 3

export interface OpeningQuestDraft {
  name: string
  description: string
  objective: string
  giver: string
  teaches: string[]
}

/** Pure. Null unless the answer is a whole quest from somebody who could give it. */
export function readDraft(raw: unknown, people: readonly string[]): OpeningQuestDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const text = (key: string, max: number) => (typeof r[key] === 'string' ? truncateWithEllipsis((r[key] as string).trim(), max) : '')
  const draft = { name: text('name', 80), description: text('description', 500), objective: text('objective', 300), giver: text('giver', 80) }
  const teaches = (Array.isArray(r.teaches) ? r.teaches : [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .slice(0, TEACHES)
    .map((t) => truncateWithEllipsis(t.trim(), 400))
  if (!draft.name || !draft.description || !draft.objective || !draft.giver || teaches.length === 0) return null
  const giver = people.length === 0 ? draft.giver : people.find((p) => p.toLowerCase() === draft.giver.toLowerCase())
  return giver ? { ...draft, giver, teaches } : null
}

/** Pure. What the storyteller is told for as long as the quest is open. */
export function openingGuidance(quest: { name: string; status: string; teaches: string[] }): string {
  return `## Opening quest: "${quest.name}"
Whoever is playing may know nothing about this world. This quest is how they find their feet in it.
What they should come away knowing:
${quest.teaches.map((t) => `- ${t}`).join('\n')}
- At most one of these in a turn, and only when what the character is doing brings it up. Show it happening, or have somebody mention it for reasons of their own. Nobody lectures, and the narration never stops to explain.
- The first time a name or a word from this world comes up, make it plain from context what it is.
- Judge what the character would already know. What is ordinary to them is never explained to them: let it show in how they go about it.
- Keep the job small and the way forward clear. It should be over in two or three scenes.
- Following it is up to them. If they turn it down or wander off, let them.`
}

/** The open one, if there is one. */
export async function openOpeningQuest(campaignId: string) {
  return prisma.quest.findFirst({
    where: { campaignId, needKind: OPENING, status: { in: ['OFFERED', 'ACTIVE'] } },
    select: { name: true, status: true, description: true, objective: true, givenBy: true, teaches: true },
  })
}

/**
 * Before a world's first scene. A world whose quest could not be written opens
 * without one: nobody is kept out of their first scene by it.
 */
export async function prepareOpeningQuest(campaignId: string, characterIds: string[] | undefined, sceneId: string): Promise<void> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { title: true, universe: true, description: true, initialWorldSeed: true, openingQuest: true },
  })
  const apiKey = chatApiKey()
  if (!campaign?.openingQuest || !apiKey) return
  if (await prisma.quest.findFirst({ where: { campaignId, needKind: OPENING }, select: { id: true } })) return

  const party = await prisma.character.findMany({
    where: { campaignId, isAlive: true, ...(characterIds?.length ? { id: { in: characterIds } } : {}) },
    select: { name: true, description: true, backstory: true, goals: true, currentLocation: true, locationId: true },
  })
  if (party.length === 0) return

  const here = new Set(party.flatMap((c) => c.locationId ?? []))
  const [everybody, places, powers, safety] = await Promise.all([
    prisma.nPC.findMany({
      where: { campaignId, isAlive: true },
      orderBy: [{ importance: 'desc' }, { id: 'asc' }],
      take: 300,
      select: { id: true, name: true, description: true, locationId: true, currentLocation: true, factionId: true },
    }),
    prisma.location.findMany({ where: { campaignId, isDiscovered: true }, orderBy: { name: 'asc' }, take: 20, select: { name: true, description: true } }),
    prisma.faction.findMany({ where: { campaignId, isActive: true }, select: { id: true, name: true, description: true, resources: true, leaderCharacterId: true, isDiscovered: true } }),
    prisma.campaignSafetySettings.findUnique({ where: { campaignId }, select: { lines: true, veils: true } }),
  ])
  // Somebody where the party is standing, before anybody more important elsewhere.
  const nearby = everybody.filter((p) => p.locationId && here.has(p.locationId))
  const people = (nearby.length > 0 ? nearby : everybody).slice(0, MOST_PEOPLE)
  const lore = await retrieveRelevantLore(
    campaignId,
    party.map((c) => `${c.currentLocation ?? ''}. ${c.description ?? ''} ${c.goals ?? ''}`).join('\n'),
    { minSimilarity: 0.7 }
  )

  const system = `You write the first quest of a story set in ${campaign.universe || 'a world of its own'}, for a player who may know nothing about that world.

Somebody who lives there asks the characters for something small and concrete. Doing it takes them past the two or three things that matter most for getting by in this world: how its power works, who holds sway, what people there fear or want. They learn by doing it, never by being told.

- Small: two or three scenes, close to where they already are. Nobody is saving the world.
- One problem and one thing asked. No second errand tacked on, no conditions.
- A reason of the giver's own to ask, and a reason to ask these people.
- Something to find out, decide or argue over, not only something to fetch.
- It must make sense to somebody who has never heard of this world. Use at most two of its names or special words in the description.
- What it teaches must be stated in what follows. Never guess at how the world works. Small things, like what broke and where, are yours to invent.
- The CHARACTERS listed are everybody there is. Do not mention others with them.
- Write plainly. No secrets and no twists in the name, description or objective: the player reads them.

JSON only:
{"name": "short title", "giver": "${people.length > 0 ? 'the exact name of one of the PEOPLE' : 'the name of whoever asks'}", "description": "two short sentences: what is wrong, and what they are asking", "objective": "one short line: what done looks like", "teaches": ["${TEACHES} entries, for the storyteller only: one thing about this world worth knowing, and where in the quest it comes up"]}`

  const about = (name: string, description: string | null) => `- ${name}${description ? `: ${truncateWithEllipsis(description, 180)}` : ''}`
  const user = [
    `WORLD: ${campaign.title}. ${truncateWithEllipsis(campaign.description || campaign.initialWorldSeed || '', 900)}`,
    `CHARACTERS:\n${party.map((c) => `${about(c.name, c.description)}${c.currentLocation ? ` Is at ${c.currentLocation}.` : ''}${c.backstory ? ` Background: ${truncateWithEllipsis(c.backstory, 300)}` : ''}${c.goals ? ` Wants: ${truncateWithEllipsis(c.goals, 150)}` : ''}`).join('\n')}`,
    people.length > 0 && `PEOPLE:\n${people.map((p) => `${about(p.name, p.description)}${p.currentLocation ? ` Is at ${p.currentLocation}.` : ''}`).join('\n')}`,
    places.length > 0 && `PLACES:\n${places.map((p) => about(p.name, p.description)).join('\n')}`,
    powers.some((f) => f.isDiscovered) && `POWERS:\n${powers.filter((f) => f.isDiscovered).slice(0, 8).map((f) => about(f.name, f.description)).join('\n')}`,
    lore.length > 0 && `WHAT IS KNOWN OF THIS WORLD:\n${lore.map((l) => `- ${l.title}: ${truncateWithEllipsis(l.content, 500)}`).join('\n')}`,
    safety?.lines.length && `NEVER INCLUDE OR APPROACH: ${safety.lines.join('; ')}`,
    safety?.veils.length && `ONLY EVER OFF-PAGE: ${safety.veils.join('; ')}`,
  ].filter(Boolean).join('\n\n')

  const draft = await write(campaignId, sceneId, apiKey, system, user, people.map((p) => p.name))
  if (!draft) return

  const giver = people.find((p) => p.name === draft.giver)
  const asker: Asker | null = giver ? { kind: 'npc', id: giver.id, name: giver.name, factionId: giver.factionId } : null
  const reward = asker && rewardFrom(asker, new Map(powers.map((f) => [f.id, f])), false)
  await prisma.$transaction(async (tx) => {
    await tx.quest.createMany({
      skipDuplicates: true,
      data: {
        campaignId, name: draft.name, description: draft.description, objective: draft.objective, objectiveKey: questObjectiveKey(draft.name),
        status: 'OFFERED', needKind: OPENING, teaches: draft.teaches,
        givenBy: draft.giver, givenByNpcId: giver?.id ?? null, reward: reward?.text ?? 'Whatever they can spare', rewardGold: reward?.gold ?? null,
      },
    })
    // The characters are about to meet them.
    if (giver) await tx.nPC.update({ where: { id: giver.id }, data: { isDiscovered: true } })
  })
}

async function write(campaignId: string, sceneId: string, apiKey: string, systemPrompt: string, userPrompt: string, people: string[]): Promise<OpeningQuestDraft | null> {
  // Not the flagship: the player is waiting for their first scene.
  for (const model of [AI_MODELS.BACKUP, AI_MODELS.EFFICIENT]) {
    const startTime = Date.now()
    const result = await callChatCompletion({ apiKey, model, systemPrompt, userPrompt, temperature: 0.8, maxTokens: 900, jsonMode: true })
    if (!result.ok) {
      console.error(`Opening quest failed on ${model} (${result.status})`)
      continue
    }
    await recordAICost({
      campaignId, model, sceneId, requestType: 'opening_quest',
      inputTokens: result.usage.prompt_tokens || estimateTokenCount(systemPrompt + userPrompt),
      outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
      responseTimeMs: Date.now() - startTime, success: true,
    }).catch(console.error)
    try {
      const draft = readDraft(JSON.parse(result.content), people)
      if (draft) return draft
    } catch {
      // Not JSON. The next one may manage it.
    }
    console.error(`Opening quest from ${model} was not usable`)
  }
  return null
}
