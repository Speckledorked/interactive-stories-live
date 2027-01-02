// Time passing over somebody's injuries, against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run injuries.liveDb

import { afterAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { injuryFrom, INJURIES } from '../injuries'
import { parseHarmState } from '../harm'
import { applyNaturalRecovery } from '../turnFollowUps'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('lasting injuries — real database', () => {
  const prisma = new PrismaClient()
  const made = { campaigns: [] as string[], users: [] as string[] }

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('mend at full health, are remembered, and leave a lost part lost', async () => {
    const user = await prisma.user.create({ data: { email: `injury-${Date.now()}@example.com` } })
    made.users.push(user.id)
    const campaign = await prisma.campaign.create({ data: { title: 'Mending', aiSystemPrompt: 't', initialWorldSeed: 't' } })
    made.campaigns.push(campaign.id)
    const wren = await prisma.character.create({
      data: {
        campaignId: campaign.id, userId: user.id, name: 'Wren', harm: 0,
        conditions: { conditions: [injuryFrom('leg', false, 1), injuryFrom('hand', true, 1)] } as object,
      },
    })
    const now = async () => parseHarmState((await prisma.character.findUniqueOrThrow({ where: { id: wren.id } })).conditions)

    await applyNaturalRecovery(campaign.id, 48, 2)
    expect((await now()).conditions[0].mendHours).toBe(INJURIES.leg.mendHours! - 48)

    await applyNaturalRecovery(campaign.id, INJURIES.leg.mendHours!, 7)
    const healed = await now()
    expect(healed.conditions.map((c) => c.name)).toEqual(['Lost Hand'])
    expect(healed.conditionHistory).toEqual([expect.objectContaining({ name: 'Bad Leg', resolvedAt: 7 })])
  })
})
