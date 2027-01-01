// Where an origin card begins: the rank it holds, if any, and what it can
// already do. A farmhand and a veteran should not start level in any world.
//
// Cards say so when they are written (lib/ai/worldExtras.ts). placeCards asks
// for the ones written before that.

import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { AI_MODELS } from '@/lib/ai/models'
import { recordAICost, estimateTokenCount } from '@/lib/ai/cost-tracker'
import { chatApiKey } from '@/lib/ai/provider'
import { NO_RANK, parseAdvancementTrack, resolveTierKey, startingTierKey, tierProgress, type AdvancementTrack } from './advancementTrack'

const MOST_POWERS = 4

export const START_RULES = `- starting_rank: the exact label of a rank from the ladder, or "none" for someone who has not earned one. Go by who they are, not by what would be useful: a stranger from another world, a farmhand or a hopeful usually has none, a trained member of an order has a low one, and someone with years of it behind them has more. Never higher than the middle of the ladder. They should not all start level
- starting_capability_keys: 0-${MOST_POWERS} keys of what they can ALREADY do, chosen ONLY from the capability list, never secret ones. Someone with a rank has the powers that rank takes, and the simpler ones those build on. Someone with no rank and no training has none`

interface Node { id: string; key: string; name: string; domain: string; prerequisites: Array<{ prerequisiteCapabilityId: string }> }

/** Pure: a rank and powers as a model gave them, tidied. The rank is matched to the ladder when read. */
export function parseStart(raw: any): { startingTier: string | null; startingCapabilityKeys: string[] } {
  const rank = typeof raw?.starting_rank === 'string' ? raw.starting_rank.trim().slice(0, 40) : ''
  return {
    startingTier: rank ? (/^(none|unranked|no rank)$/i.test(rank) ? NO_RANK : rank) : null,
    startingCapabilityKeys: Array.isArray(raw?.starting_capability_keys)
      ? [...new Set<string>(raw.starting_capability_keys.filter((k: unknown) => typeof k === 'string'))].slice(0, MOST_POWERS)
      : [],
  }
}

/**
 * Pure: the powers a card can really begin with, by the rules creation checks.
 * What rests on something the card lacks goes, and so does what is over a limit.
 */
export function cardPowers(keys: string[], nodes: Node[], track: AdvancementTrack | null): Node[] {
  let kept = keys.flatMap((k) => nodes.find((n) => n.key === k) ?? [])
  const holds = (n: Node) => n.prerequisites.every((p) => kept.some((k) => k.id === p.prerequisiteCapabilityId))
  const settle = () => { while (!kept.every(holds)) kept = kept.filter(holds) }
  settle()
  for (const group of track?.slotGroups ?? []) {
    let room = group.capacity
    kept = kept.filter((n) => n.domain !== group.domain || room-- > 0)
  }
  settle()
  return kept
}

interface Card { originFamiliarity: string; startingTier: string | null; startingCapabilityKeys: string[] }

/** Pure: a card's start as the creation forms use it. `startsAs` is for the player to read. */
export function cardStart(card: Card, nodes: Node[], track: AdvancementTrack | null) {
  const powers = cardPowers(card.startingCapabilityKeys ?? [], nodes, track)
  const tier = card.startingTier === NO_RANK ? null
    : resolveTierKey(track, card.startingTier) ??
      startingTierKey(track, { outsider: card.originFamiliarity === 'OUTSIDER', hasPowers: powers.length > 0 })
  const ranks = !!track && track.tiers.length > 0
  const said = [
    ranks && (tier ? `Begins at ${tierProgress(track, tier)!.label}` : 'Begins without a rank'),
    powers.length > 0 && `${ranks ? 'already has' : 'Already has'} ${powers.map((p) => p.name).join(', ')}`,
  ].filter(Boolean)
  return {
    startingTier: ranks ? tier ?? NO_RANK : null,
    startingCapabilityIds: powers.map((p) => p.id),
    startsAs: said.length > 0 ? `${said.join(said.length > 1 && !tier ? ', but ' : ' and ')}.` : null,
  }
}

/** What players may see and begin with. */
export const openPowers = (campaignId: string): Promise<Node[]> => prisma.campaignCapability.findMany({
  where: { campaignId, isSecret: false, isShadow: false },
  select: { id: true, key: true, name: true, domain: true, prerequisites: { select: { prerequisiteCapabilityId: true } } },
  orderBy: [{ domain: 'asc' }, { tier: 'asc' }, { name: 'asc' }],
})

export function buildStartsPrompt(universe: string | null, track: AdvancementTrack, nodes: Node[], cards: Array<{ name: string; description: string }>): string {
  const name = new Map(nodes.map((n) => [n.id, n.key]))
  return `Setting: ${universe || 'original'}

THE RANK LADDER, lowest first:
${track.tiers.map((t) => `- ${t.label}${t.description ? `: ${t.description}` : ''}`).join('\n')}

CAPABILITIES:
${nodes.map((n) => {
  const needs = n.prerequisites.flatMap((p) => name.get(p.prerequisiteCapabilityId) ?? [])
  return `- ${n.key} (${n.domain}${needs.length > 0 ? `, builds on ${needs.join(', ')}` : ''})`
}).join('\n') || '(none)'}

THE CHARACTERS A NEW PLAYER CAN CHOOSE:
${cards.map((c) => `- ${c.name}: ${c.description}`).join('\n')}

Say where each of them begins.
${START_RULES}

Return {"starts": [{"name": "exact name from the list", "starting_rank": "...", "starting_capability_keys": []}]}`
}

const SYSTEM = 'You place characters fairly in the world of a tabletop roleplaying game. JSON only.'

/** Give a start to the cards written without one. Returns how many; null when nothing usable came back. */
export async function placeCards(campaignId: string): Promise<number | null> {
  const [campaign, cards] = await Promise.all([
    prisma.campaign.findUnique({ where: { id: campaignId }, select: { universe: true, advancementTrack: true } }),
    prisma.campaignArchetype.findMany({ where: { campaignId, startingTier: null, takenAt: null }, select: { id: true, name: true, description: true, originFamiliarity: true } }),
  ])
  const track = parseAdvancementTrack(campaign?.advancementTrack)
  if (!track || track.tiers.length === 0 || cards.length === 0) return 0
  const apiKey = chatApiKey()
  if (!apiKey) return null

  const nodes = await openPowers(campaignId)
  const userPrompt = buildStartsPrompt(campaign?.universe ?? null, track, nodes, cards)
  const startTime = Date.now()
  const result = await callChatCompletion({
    apiKey, model: AI_MODELS.EFFICIENT, systemPrompt: SYSTEM, userPrompt, temperature: 0.4, maxTokens: 1500, jsonMode: true,
  })
  if (!result.ok) return null
  await recordAICost({
    campaignId,
    model: AI_MODELS.EFFICIENT,
    requestType: 'card_starts',
    inputTokens: result.usage.prompt_tokens || estimateTokenCount(SYSTEM + userPrompt),
    outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
    responseTimeMs: Date.now() - startTime,
    success: true,
  }).catch(console.error)

  let starts: unknown
  try { starts = JSON.parse(result.content)?.starts } catch { return null }
  if (!Array.isArray(starts)) return null
  for (const card of cards) {
    const { startingTier, startingCapabilityKeys } = parseStart(
      starts.find((s) => typeof s?.name === 'string' && s.name.trim().toLowerCase() === card.name.trim().toLowerCase())
    )
    await prisma.campaignArchetype.update({
      where: { id: card.id },
      // One left out is given the ordinary start, so it is not asked for for ever.
      data: {
        startingTier: startingTier ?? startingTierKey(track, { outsider: card.originFamiliarity === 'OUTSIDER' }) ?? NO_RANK,
        startingCapabilityKeys: cardPowers(startingCapabilityKeys, nodes, track).map((n) => n.key),
      },
    })
  }
  return cards.length
}
