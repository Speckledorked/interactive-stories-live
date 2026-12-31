// A town's whole arc against real Postgres: ruined, emptied, rebuilt by its
// owner, and lived in again. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run townRecovery.liveDb

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { persistWorldEvents } from '../worldEventLog'
import { tickLocationCondition } from '../locationConditionTick'
import { tickMigration } from '../migrationTick'
import { tickHomecoming } from '../homecomingTick'
import type { WorldChange } from '../types'
import { simTurn } from '@/lib/game/turnClock'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('a town that recovers (real database)', () => {
  const prisma = new PrismaClient()
  let campaignId: string

  beforeAll(async () => {
    const campaign = await prisma.campaign.create({
      data: { title: 'Recovery Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' },
    })
    campaignId = campaign.id
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('is rebuilt, and everyone who fled comes home, once', async () => {
    const owner = await prisma.faction.create({ data: { campaignId, name: 'Iron Court', resources: 90, stability: 80 } })
    const town = await prisma.location.create({
      data: { campaignId, name: 'Oldford', conditionScore: 10, population: 100, ownerFactionId: owner.id },
    })
    const haven = await prisma.location.create({
      data: { campaignId, name: 'Highkeep', conditionScore: 90, population: 500 },
    })
    const mira = await prisma.nPC.create({
      data: { campaignId, name: 'Mira', locationId: town.id, currentLocation: 'Oldford' },
    })

    const news: WorldChange[] = []
    let emptiest = 100
    let miraLeft = false
    for (let turn = 1; turn <= 60; turn++) {
      const ctx = { campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma }
      const changes: WorldChange[] = []
      for (const handler of [tickLocationCondition, tickMigration, tickHomecoming]) {
        changes.push(...(await handler(ctx)).changes)
      }
      await persistWorldEvents(campaignId, simTurn(turn), changes)
      news.push(...changes.filter((c) => c.significant))

      const [t, h, m] = await Promise.all([
        prisma.location.findUniqueOrThrow({ where: { id: town.id } }),
        prisma.location.findUniqueOrThrow({ where: { id: haven.id } }),
        prisma.nPC.findUniqueOrThrow({ where: { id: mira.id } }),
      ])
      expect(t.population! + h.population!).toBe(600) // nobody made or lost
      emptiest = Math.min(emptiest, t.population!)
      miraLeft ||= m.locationId === haven.id
    }

    const after = await prisma.location.findUniqueOrThrow({ where: { id: town.id } })
    expect(emptiest).toBeLessThan(100)
    expect(after).toMatchObject({ conditionScore: 60, population: 100 })
    expect(miraLeft).toBe(true)
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: mira.id } })).currentLocation).toBe('Oldford')
    // 10 to 60 at three a turn: seventeen turns, each paid for.
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: owner.id } })).resources).toBe(73)

    expect(news.filter((c) => c.field === 'conditionScore')).toHaveLength(1)
    expect(news.filter((c) => c.field === 'homecoming')).toHaveLength(1)
    expect(news.filter((c) => c.entityType === 'NPC').map((c) => c.newValue)).toEqual(['Highkeep', 'Oldford'])
  })
})
