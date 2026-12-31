// The clock on screen and the clock on record have to be the same clock.
import { describe, it, expect, afterAll } from 'vitest'

const RUN = process.env.RUN_DB_TESTS === '1'

describe.skipIf(!RUN)('bankRealTime (live DB)', () => {
  const ids: string[] = []
  afterAll(async () => {
    const { prisma } = await import('@/lib/prisma')
    await prisma.campaign.deleteMany({ where: { id: { in: ids } } })
  })

  it('writes down what the live clock was already showing, once', async () => {
    const { prisma } = await import('@/lib/prisma')
    const { bankRealTime } = await import('../realTime')
    const { liveGameHours } = await import('../cronHeartbeat')
    const now = new Date()
    const campaign = await prisma.campaign.create({
      data: {
        title: 'Clock', description: '', universe: 'Test', aiSystemPrompt: '', initialWorldSeed: '',
        worldMeta: {
          create: {
            currentInGameDate: '', totalElapsedGameHours: 10, hoursBankedSinceLastHeartbeat: 3,
            lastRealTimeTickAt: new Date(now.getTime() - 5 * 3_600_000),
          },
        },
      },
      include: { worldMeta: true },
    })
    ids.push(campaign.id)
    const shown = liveGameHours(campaign.worldMeta, null, now)

    // A sweep and an opening scene landing together must not both count it.
    await Promise.all([1, 2].map(() => bankRealTime(campaign.id, campaign.worldMeta!, null, now)))

    const after = await prisma.worldMeta.findUniqueOrThrow({ where: { campaignId: campaign.id } })
    expect(after.totalElapsedGameHours).toBeCloseTo(shown)
    expect(liveGameHours(after, null, now)).toBeCloseTo(shown)
    expect(after.hoursSinceWorldTurn).toBeCloseTo(2) // five passed, three were already played
  })
})
