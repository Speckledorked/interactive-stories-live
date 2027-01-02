import { expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { holdRankPower } from '../rankNeeds'

it.skipIf(!process.env.RUN_DB_TESTS)('is chosen once, even by two taps at a time', async () => {
  const user = await prisma.user.create({ data: { email: `hold-${Date.now()}@example.com`, password: 'x' } as any })
  const campaign = await prisma.campaign.create({
    data: { title: 'Hold', description: '', aiSystemPrompt: 't', initialWorldSeed: 't', universe: 'x', advancementTrack: {
      tiers: [{ key: 'iron', label: 'Iron' }, { key: 'bronze', label: 'Bronze' }], slotGroups: [], rankTakes: ['Art'],
    } } as any,
  })
  try {
    const make = (key: string, over: object = {}) => prisma.campaignCapability.create({ data: { campaignId: campaign.id, key, name: key, domain: 'Art', tier: 1, ...over } as any })
    const [fire, sea, secret] = await Promise.all([make('fire'), make('sea'), make('secret', { isSecret: true })])
    const hero = await prisma.character.create({ data: { campaignId: campaign.id, userId: user.id, name: 'H', advancementTier: 'iron' } as any })
    await prisma.characterCapability.create({ data: { characterId: hero.id, capabilityId: fire.id, state: 'GLIMPSED' } as any })

    expect(await holdRankPower(campaign.id, hero.id, secret.id)).toBe(false)
    expect(await holdRankPower('elsewhere', hero.id, fire.id)).toBe(false)
    expect((await Promise.all([holdRankPower(campaign.id, hero.id, fire.id), holdRankPower(campaign.id, hero.id, sea.id)])).sort()).toEqual([false, true])
    const held = await prisma.characterCapability.findMany({ where: { characterId: hero.id, state: 'UNLOCKED' } })
    expect(held).toHaveLength(1)
    expect(held[0].proficiency).toBeGreaterThan(0)
  } finally {
    await prisma.campaign.delete({ where: { id: campaign.id } })
    await prisma.user.delete({ where: { id: user.id } })
  }
})
