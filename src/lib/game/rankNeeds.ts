// Whether a rank here takes a power to hold. Worlds differ: in some nobody has
// a rank without the magic it is built on, in others it is only a title. New
// worlds say so when their ranks are written; this asks for the ones before.

import { prisma } from '@/lib/prisma'
import { askForJson, canAsk } from '@/lib/ai/askForJson'
import { parseAdvancementTrack, rankLacks, type AdvancementTrack } from './advancementTrack'
import { UNLOCK_STARTING_PROFICIENCY } from './capabilities'
import { openPowers } from './cardStarts'
import { rankChoices } from './rankPowers'

/** Pure: whether there are ranks here that nobody has been asked about. */
export const needsAsking = (track: AdvancementTrack | null): boolean => !!track && track.tiers.length > 0 && track.rankTakes === undefined

export function buildRankNeedsPrompt(universe: string | null, track: AdvancementTrack, kinds: Map<string, string[]>): string {
  return `Setting: ${universe || 'original'}

THE RANK LADDER, lowest first:
${track.tiers.map((t) => `- ${t.label}${t.description ? `: ${t.description}` : ''}`).join('\n')}

KINDS OF POWER AND SKILL HERE:
${[...kinds].map(([domain, names]) => `- ${domain}: ${names.slice(0, 5).join(', ')}`).join('\n')}

Is a rank on that ladder built on a power? List the kinds of which somebody must have at least one before they can hold a real rank in this fiction. Give an empty list when a rank is a title, an office or a grade that somebody could be given without any.

Return {"rank_takes": ["exact kind from the list"]}`
}

/** Ask once and keep the answer. True when there was something to settle; null when nothing usable came back. */
export async function settleRankNeeds(campaignId: string): Promise<boolean | null> {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { universe: true, advancementTrack: true } })
  const track = parseAdvancementTrack(campaign?.advancementTrack)
  if (!track || !needsAsking(track)) return false
  // Only what players may know of: the answer is shown to somebody making a character.
  const powers = await prisma.campaignCapability.findMany({
    where: { campaignId, isSecret: false, isShadow: false }, select: { name: true, domain: true }, orderBy: [{ tier: 'asc' }, { name: 'asc' }],
  })
  // Nothing to build a rank on yet. Left unasked, in case there is later.
  if (powers.length === 0) return false
  if (!canAsk()) return null
  const kinds = new Map<string, string[]>()
  for (const p of powers) kinds.set(p.domain, [...(kinds.get(p.domain) ?? []), p.name])
  const rankTakes = await askForJson<string[]>({
    campaignId, purpose: 'rank_needs', temperature: 0, maxTokens: 300,
    system: 'You know how ranks work in the worlds of fiction. JSON only.',
    prompt: buildRankNeedsPrompt(campaign?.universe ?? null, track, kinds),
  }, (answer) => {
    if (!Array.isArray(answer?.rank_takes)) return null
    const known = [...kinds.keys()].filter((d) => answer.rank_takes.some((a: unknown) => typeof a === 'string' && a.trim().toLowerCase() === d.trim().toLowerCase()))
    // Named something, and none of it is here: no answer at all.
    return answer.rank_takes.length > 0 && known.length === 0 ? null : known
  })
  if (!rankTakes) return null
  await prisma.campaign.update({ where: { id: campaignId }, data: { advancementTrack: { ...track, rankTakes } as object } })
  return true
}

/** Write down what somebody's rank is built on, as they chose it. False when it is not theirs to choose, or no longer. */
export const holdRankPower = (campaignId: string, characterId: string, powerId: string): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    // Two taps at once would otherwise give them two.
    await tx.$queryRaw`SELECT 1 FROM "Character" WHERE id = ${characterId} FOR UPDATE`
    const [campaign, character, nodes] = await Promise.all([
      tx.campaign.findUnique({ where: { id: campaignId }, select: { advancementTrack: true } }),
      tx.character.findUnique({
        where: { id: characterId, campaignId },
        select: { advancementTier: true, capabilities: { where: { state: 'UNLOCKED' }, select: { capabilityId: true, capability: { select: { domain: true } } } } },
      }),
      openPowers(campaignId),
    ])
    const track = parseAdvancementTrack(campaign?.advancementTrack)
    if (!character || !rankLacks(track, character.advancementTier, character.capabilities.map((c) => c.capability.domain))) return false
    const choice = rankChoices(track, nodes, character.capabilities.map((c) => c.capabilityId)).find((c) => c.id === powerId)
    if (!choice) return false
    for (const capabilityId of choice.adds) {
      const known = { state: 'UNLOCKED' as const, proficiency: UNLOCK_STARTING_PROFICIENCY, unlockedAt: new Date(), source: 'What their rank was built on' }
      await tx.characterCapability.upsert({
        where: { characterId_capabilityId: { characterId, capabilityId } },
        create: { characterId, capabilityId, ...known }, update: known,
      })
    }
    return true
  })
