import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const answer = vi.hoisted(() => ({ content: '' }))
vi.mock('@/lib/ai/provider', async (real) => ({ ...(await real<object>()), chatApiKey: () => 'k' }))
vi.mock('@/lib/ai/chatCompletion', () => ({ callChatCompletion: vi.fn(async () => ({ ok: true, content: answer.content, usage: { prompt_tokens: 1, completion_tokens: 1 } })) }))
vi.mock('../portraits', () => ({ requestPortrait: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { placeCards } from '../cardStarts'
import { createCharacter } from '../characterCreation'

describe.skipIf(!process.env.RUN_DB_TESTS)('where characters begin', () => {
  let campaignId = ''
  let userId = ''
  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `starts-${Date.now()}@example.com`, password: 'x' } as any })).id
    campaignId = (await prisma.campaign.create({
      data: { title: 'Starts', description: '', aiSystemPrompt: 't', initialWorldSeed: 't', universe: 'x', advancementTrack: { tiers: [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }], slotGroups: [] } } as any,
    })).id
    await prisma.campaignCapability.create({ data: { campaignId, key: 'tracking', name: 'Tracking', domain: 'Craft', tier: 1 } as any })
    await prisma.campaignArchetype.createMany({
      data: ['Hunter', 'Farmhand', 'Forgotten'].map((name) => ({ campaignId, name, description: 'd', originFamiliarity: 'NATIVE' as const })),
    })
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } })
    await prisma.user.delete({ where: { id: userId } })
  })

  it('gives every card a start once, and does not ask again', async () => {
    answer.content = JSON.stringify({ starts: [
      { name: 'hunter', starting_rank: 'Bronze', starting_capability_keys: ['tracking', 'made-up'] },
      { name: 'Farmhand', starting_rank: 'none', starting_capability_keys: [] },
    ] })
    expect(await placeCards(campaignId)).toBe(3)
    const cards = await prisma.campaignArchetype.findMany({ where: { campaignId }, orderBy: { name: 'asc' } })
    expect(cards.map((c) => [c.name, c.startingTier, c.startingCapabilityKeys])).toEqual([
      ['Farmhand', 'none', []], ['Forgotten', 'iron', []], ['Hunter', 'Bronze', ['tracking']],
    ])
    expect(await placeCards(campaignId)).toBe(0)
    expect(callChatCompletion).toHaveBeenCalledTimes(1)
  })

  it('lets anyone begin unranked, and not only outsiders', async () => {
    const tier = async (body: object) => (await createCharacter(campaignId, userId, { name: 'A', ...body } as any)).advancementTier
    expect(await tier({ advancementTier: 'none' })).toBeNull()
    expect(await tier({ advancementTier: 'bronze' })).toBe('bronze')
    expect(await tier({})).toBe('iron')
    expect(await tier({ originFamiliarity: 'OUTSIDER' })).toBeNull()
  })
})
