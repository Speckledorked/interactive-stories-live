import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const answer = vi.hoisted(() => ({ content: '' }))
vi.mock('@/lib/ai/provider', async (real) => ({ ...(await real<object>()), chatApiKey: () => 'k' }))
vi.mock('@/lib/ai/chatCompletion', () => ({ callChatCompletion: vi.fn(async () => ({ ok: true, content: answer.content, usage: { prompt_tokens: 1, completion_tokens: 1 } })) }))
vi.mock('../portraits', () => ({ requestPortrait: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { parseAdvancementTrack } from '../advancementTrack'
import { createCharacter } from '../characterCreation'
import { settleRankNeeds } from '../rankNeeds'
import { applyCharacterChanges } from '../worldUpdaters/characters'

describe.skipIf(!process.env.RUN_DB_TESTS)('a rank that takes a power', () => {
  let campaignId = ''
  let userId = ''
  let fire = ''
  const track = async () => parseAdvancementTrack((await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })).advancementTrack)
  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `needs-${Date.now()}@example.com`, password: 'x' } as any })).id
    campaignId = (await prisma.campaign.create({
      data: { title: 'Needs', description: '', aiSystemPrompt: 't', initialWorldSeed: 't', universe: 'x', advancementTrack: {
        tiers: [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }], slotGroups: [{ key: 'arts', label: 'Arts', capacity: 2, domain: 'Art' }],
      } } as any,
    })).id
    fire = (await prisma.campaignCapability.create({ data: { campaignId, key: 'fire', name: 'Fire', domain: 'Art', tier: 1 } as any })).id
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } })
    await prisma.user.delete({ where: { id: userId } })
  })
  const make = (body: object) => createCharacter(campaignId, userId, { name: 'A', ...body } as any)

  it('asks once, and leaves it open when the answer is no use', async () => {
    answer.content = '{"rank_takes": ["Nonsense"]}'
    expect(await settleRankNeeds(campaignId)).toBeNull()
    expect((await make({ advancementTier: 'bronze' })).advancementTier).toBe('bronze')
    answer.content = '{"rank_takes": ["art"]}'
    expect(await settleRankNeeds(campaignId)).toBe(true)
    expect((await track())!.rankTakes).toEqual(['Art'])
    vi.mocked(callChatCompletion).mockClear()
    expect(await settleRankNeeds(campaignId)).toBe(false)
    expect(callChatCompletion).not.toHaveBeenCalled()
  })

  it('is refused to a new character without one, and a beginner starts without a rank', async () => {
    await expect(make({ advancementTier: 'bronze' })).rejects.toThrow('takes a power of its own (Arts)')
    expect((await make({})).advancementTier).toBeNull()
    expect((await make({ advancementTier: 'bronze', startingCapabilityIds: [fire] })).advancementTier).toBe('bronze')
  })

  it('is reached in play only with one, which can come in the same telling', async () => {
    const hero = await make({})
    const told = async (changes: object) => {
      const fresh = await prisma.character.findUniqueOrThrow({ where: { id: hero.id } })
      const { gateRefusals } = await prisma.$transaction(async (tx) => applyCharacterChanges(
        tx, campaignId, 1, [{ character_name_or_id: hero.id, changes }] as any, [fresh], [], async () => null, track, true,
      ))
      return [gateRefusals.length, (await prisma.character.findUniqueOrThrow({ where: { id: hero.id } })).advancementTier]
    }
    expect(await told({ advancement_tier: 'Iron' })).toEqual([1, null])
    expect(await told({ advancement_tier: 'Iron', capability_changes: [{ capability_key: 'fire', change: 'unlock', reason: 'r' }] })).toEqual([0, 'iron'])
    expect(await told({ advancement_tier: 'Bronze' })).toEqual([0, 'bronze'])
  })
})
