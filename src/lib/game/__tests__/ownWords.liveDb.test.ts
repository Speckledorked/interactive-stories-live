import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { hasBeenInAScene } from '../ownWords'

describe.skipIf(!process.env.RUN_DB_TESTS)('whether a character has been in a scene', () => {
  let campaignId = ''
  let userId = ''
  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `words-${Date.now()}@example.com`, password: 'x' } as any })).id
    campaignId = (await prisma.campaign.create({ data: { title: 'Words', description: '', aiSystemPrompt: 't', initialWorldSeed: 't', universe: 'x' } as any })).id
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } })
    await prisma.user.delete({ where: { id: userId } })
  })

  it('is told apart from being in the campaign while others play', async () => {
    const [played, waiting] = await Promise.all(['A', 'B'].map((name) => prisma.character.create({ data: { campaignId, userId, name } as any })))
    await prisma.scene.create({ data: { campaignId, sceneNumber: 1, sceneIntroText: 'x', participants: { characterIds: [played.id], userIds: [userId] } } as any })
    expect(await hasBeenInAScene(campaignId, played.id)).toBe(true)
    expect(await hasBeenInAScene(campaignId, waiting.id)).toBe(false)
  })
})
