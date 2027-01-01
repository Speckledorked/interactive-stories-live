import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ai = vi.hoisted(() => ({ reply: null as null | object, prompt: '' }))
vi.mock('@/lib/ai/provider', async (real) => ({ ...(await real<object>()), chatApiKey: () => 'k' }))
vi.mock('@/lib/ai/chatCompletion', () => ({
  callChatCompletion: vi.fn(async ({ userPrompt }: { userPrompt: string }) => {
    ai.prompt = userPrompt
    return ai.reply ? { ok: true, content: JSON.stringify(ai.reply), usage: { prompt_tokens: 1, completion_tokens: 1 } } : { ok: false, status: 402 }
  }),
}))
vi.mock('@/lib/jobs/kickInternalWorker', async (real) => ({ ...(await real<object>()), kickInternalWorker: vi.fn() }))
vi.mock('../portraits', () => ({ requestPortrait: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { createCharacter } from '../characterCreation'
import { askForOverdueCards, CardTakenError, replaceCard } from '../takenCards'

describe.skipIf(!process.env.RUN_DB_TESTS)('an origin card is for one character', () => {
  const made: string[] = []
  let campaignId = ''
  let userId = ''
  let cardId = ''
  const begin = (body = {}) => createCharacter(campaignId, userId, { name: 'A', archetypeId: cardId, ...body } as any)
  const cards = () => prisma.campaignArchetype.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } })
  const reply = (name: string) => ({ archetype: { name, description: 'Keeps the light.', origin_familiarity: 'NATIVE', suggested_stats: { cool: 1, hard: 1, hot: 0, sharp: 0, weird: 0 }, starting_rank: 'none' } })

  beforeEach(async () => {
    vi.clearAllMocks()
    userId ||= (await prisma.user.create({ data: { email: `taken-${Date.now()}-${Math.random()}@example.com`, password: 'x' } })).id
    campaignId = (await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    made.push(campaignId)
    cardId = (await prisma.campaignArchetype.create({ data: { campaignId, name: 'Smith', description: 'Works iron.' } })).id
  })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made } } })
    await prisma.user.delete({ where: { id: userId } })
  })

  it('goes to one of two who pick it together', async () => {
    const tries = await Promise.allSettled([begin(), begin()])
    expect(tries.map((t) => t.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((tries.find((t) => t.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(CardTakenError)
    expect(await prisma.character.count({ where: { campaignId } })).toBe(1)
  })

  it('is given back when the character could not be made', async () => {
    await expect(begin({ name: undefined })).rejects.toThrow()
    expect((await cards())[0].takenAt).toBeNull()
  })

  it('is replaced once by somebody different, however often that is asked', async () => {
    await begin()
    ai.reply = reply('Lamplighter')
    expect((await Promise.all([replaceCard(cardId), replaceCard(cardId)])).sort()).toEqual([false, true])
    expect((await cards()).map((c) => [c.name, !!c.takenAt, c.startingTier])).toEqual([['Smith', true, null], ['Lamplighter', false, 'none']])
    expect(ai.prompt).toContain('- Smith: Works iron.')
  })

  it('is asked for again later when nothing usable came back', async () => {
    await begin()
    ai.reply = null
    expect(await replaceCard(cardId)).toBe(false)
    ai.reply = reply('smith')
    expect(await replaceCard(cardId)).toBe(false)
    await askForOverdueCards(campaignId)
    expect(kickInternalWorker).not.toHaveBeenCalled()
    await prisma.campaignArchetype.update({ where: { id: cardId }, data: { takenAt: new Date(Date.now() - 600_000) } })
    await askForOverdueCards(campaignId)
    expect(kickInternalWorker).toHaveBeenCalledWith('/api/internal/write-card', { cardId }, expect.any(Function))
  })

  it('leaves a card nobody has taken alone', async () => {
    expect(await replaceCard(cardId)).toBe(false)
  })
})
