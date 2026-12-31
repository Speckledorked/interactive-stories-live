// tickQuests against real Postgres: the nested reads, the foreign keys and
// the guarded write. Opt-in, like the other *.liveDb.test.ts files:
//
//   RUN_DB_TESTS=1 npx vitest run questTick.liveDb

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { tickQuests } from '../questTick'
import { simTurn } from '@/lib/game/turnClock'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('tickQuests (real database)', () => {
  const prisma = new PrismaClient()
  let campaignId: string

  const tick = (dryRun = false) =>
    tickQuests({ campaignId, turnNumber: simTurn(5), factionCap: 10, npcCap: 20, dryRun, db: prisma })
  const makeQuest = (data: Record<string, unknown>) =>
    prisma.quest.create({ data: { campaignId, name: 'The Ledger', description: 'Find it.', reward: '50 gold', ...data } })
  const read = (id: string) => prisma.quest.findUniqueOrThrow({ where: { id } })

  beforeEach(async () => {
    const campaign = await prisma.campaign.create({
      data: { title: 'Quest Tick Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' },
    })
    campaignId = campaign.id
  })
  afterEach(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
  })
  afterAll(() => prisma.$disconnect())

  it("passes a dead giver's job to their faction's leader, once", async () => {
    const court = await prisma.faction.create({ data: { campaignId, name: 'Iron Court' } })
    const marek = await prisma.nPC.create({ data: { campaignId, name: 'Marek', factionId: court.id, isAlive: false } })
    const vess = await prisma.nPC.create({ data: { campaignId, name: 'Vess', factionId: court.id, factionRole: 'LEADER' } })
    const quest = await makeQuest({ givenBy: 'Marek', givenByNpcId: marek.id })

    expect((await tick(true)).changes).toHaveLength(1)
    expect((await read(quest.id)).givenByNpcId).toBe(marek.id) // a preview writes nothing

    expect((await tick()).changes).toHaveLength(1)
    expect(await read(quest.id)).toMatchObject({
      status: 'ACTIVE', givenBy: 'Vess', givenByNpcId: vess.id, reward: '50 gold',
      progressLog: 'Marek is dead. Vess wants the job finished.',
    })
    expect((await tick()).changes).toEqual([])
  })

  it('leaves the job open, unpaid, when nobody can take it over', async () => {
    const marek = await prisma.nPC.create({ data: { campaignId, name: 'Marek', isAlive: false } })
    const quest = await makeQuest({ givenBy: 'Marek', givenByNpcId: marek.id })
    await tick()
    expect(await read(quest.id)).toMatchObject({
      status: 'ACTIVE', givenBy: 'Marek', givenByNpcId: null, givenByFactionId: null, reward: null,
      progressLog: 'Marek is dead, and the promised reward went too: 50 gold',
    })
    expect((await tick()).changes).toEqual([])
  })

  it("moves a collapsed faction's job to its remnant", async () => {
    const court = await prisma.faction.create({ data: { campaignId, name: 'Iron Court', isActive: false } })
    const remnant = await prisma.faction.create({ data: { campaignId, name: 'Iron Court Remnant' } })
    const quest = await makeQuest({ givenBy: 'Iron Court', givenByFactionId: court.id })
    await tick()
    expect(await read(quest.id)).toMatchObject({ givenBy: 'Iron Court Remnant', givenByFactionId: remnant.id })
  })

  it('tells a quest about a war that the war is over, and leaves finished quests alone', async () => {
    const a = await prisma.faction.create({ data: { campaignId, name: 'Iron Court' } })
    const b = await prisma.faction.create({ data: { campaignId, name: 'Ash' } })
    await prisma.war.create({
      data: {
        campaignId, name: 'The Salt War', attackerFactionId: a.id, defenderFactionId: b.id,
        status: 'RESOLVED', startedTurn: 1, resolvedTurn: 5,
      },
    })
    const open = await makeQuest({ description: 'Survive the Salt War.' })
    const done = await makeQuest({ name: 'Old job', description: 'The Salt War.', status: 'COMPLETED' })
    await tick()
    expect((await read(open.id)).progressLog).toBe('The war between Iron Court and Ash is over.')
    expect((await read(done.id)).progressLog).toBeNull()
  })
})
