// src/lib/game/__tests__/resolutionBilling.liveDb.test.ts
//
// Charging real balances per turn relies on a lock, a JSON-path ledger lookup
// and row locking, none of which a mocked Prisma can prove.
//
//   RUN_DB_TESTS=1 npx vitest run resolutionBilling.liveDb

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { chargeForSceneResolution, preflightPlayerAction, preflightSceneBilling } from '../resolutionBilling'
import { addFunds } from '@/lib/payment/service'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('chargeForSceneResolution — real database', () => {
  const prisma = new PrismaClient()
  const stamp = `billing-${Date.now()}`
  let campaignId: string
  let userIds: string[]
  let sceneId: string
  let sceneNumber = 0

  // Dated well back so these rows stay out of the global daily cost totals
  // that events.liveDb.test.ts asserts on in parallel.
  const spend = (cents: number) =>
    prisma.aICostEntry.create({
      data: { campaignId, sceneId, requestType: 'scene_resolution', model: 'test', inputTokens: 1, outputTokens: 1, costMicros: cents * 10_000, createdAt: new Date(Date.now() - 200 * 86400_000) },
    })
  const balanceOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).balance
  const newScene = async (payers: string[]) => {
    sceneNumber++
    const scene = await prisma.scene.create({
      data: { campaignId, sceneNumber, sceneIntroText: 'x', participants: { characterIds: [], userIds: payers } },
    })
    sceneId = scene.id
  }

  beforeAll(async () => {
    const campaign = await prisma.campaign.create({
      data: { title: 'Billing Live Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' },
    })
    campaignId = campaign.id
    const users = await Promise.all(['a', 'b'].map(n => prisma.user.create({ data: { email: `${stamp}-${n}@example.com` } })))
    userIds = users.map(u => u.id)
  })

  beforeEach(async () => {
    await prisma.user.updateMany({ where: { id: { in: userIds } }, data: { balance: 100 } })
  })

  afterAll(async () => {
    await prisma.transaction.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  })

  it('charges each turn once, even when settled twice at the same moment', async () => {
    await newScene([userIds[0]])
    await spend(5)
    await Promise.all([1, 2, 3].map(() => chargeForSceneResolution(campaignId, sceneId)))
    expect(await balanceOf(userIds[0])).toBe(85)

    await spend(4)
    await chargeForSceneResolution(campaignId, sceneId)
    expect(await balanceOf(userIds[0])).toBe(73)
  })

  it('empties a short balance, never below zero, and leaves the other player\'s share alone', async () => {
    await newScene(userIds)
    await prisma.user.update({ where: { id: userIds[0] }, data: { balance: 4 } })
    await spend(10)
    const result = await chargeForSceneResolution(campaignId, sceneId)
    expect(result).toMatchObject({ ok: true, shortfallCents: 11 })
    expect(await balanceOf(userIds[0])).toBe(0)
    expect(await balanceOf(userIds[1])).toBe(85)
  })

  it('keeps both a top-up and a charge that land together', async () => {
    await newScene([userIds[0]])
    await spend(5)
    await Promise.all([
      chargeForSceneResolution(campaignId, sceneId),
      addFunds(userIds[0], 500, 'test top-up'),
    ])
    expect(await balanceOf(userIds[0])).toBe(585)
  })

  it('lets whoever runs the site play free, without charging anyone else for it', async () => {
    vi.stubEnv('PLATFORM_ADMIN_EMAILS', `${stamp}-A@example.com`)
    try {
      const [owner, player] = userIds
      await prisma.user.update({ where: { id: owner }, data: { balance: 0 } })
      await newScene([owner])
      await spend(10)
      expect((await preflightPlayerAction(sceneId, owner)).ok).toBe(true)
      expect((await preflightSceneBilling(sceneId)).ok).toBe(true)
      await chargeForSceneResolution(campaignId, sceneId)

      // Joining later pays half of what follows, and none of what came before.
      await prisma.scene.update({ where: { id: sceneId }, data: { participants: { characterIds: [], userIds } } })
      await spend(10)
      await chargeForSceneResolution(campaignId, sceneId)
      expect(await balanceOf(owner)).toBe(0)
      expect(await balanceOf(player)).toBe(85)

      await prisma.user.update({ where: { id: player }, data: { balance: 0 } })
      expect((await preflightPlayerAction(sceneId, player)).ok).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
