// Opt-in, like the other *.liveDb tests: RUN_DB_TESTS=1 and a real database.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

const answer = vi.hoisted(() => ({ content: '', ok: true, calls: 0 }))
vi.mock('@/lib/ai/chatCompletion', () => ({
  callChatCompletion: vi.fn(async () => { answer.calls++; return { ok: answer.ok, status: answer.ok ? 200 : 500, content: answer.content, usage: {} } }),
}))
vi.mock('@/lib/ai/provider', async (original) => ({ ...(await original<object>()), chatApiKey: () => 'test' }))
vi.mock('@/lib/ai/loreRetrieval', () => ({ retrieveRelevantLore: vi.fn(async () => []) }))

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('prepareOpeningQuest', () => {
  const prisma = new PrismaClient()
  const made: string[] = []
  const users: string[] = []
  const draft = (giver: string) => JSON.stringify({ name: 'The Missing Lamp', giver, description: 'The ferry lamp is gone.', objective: 'Bring it back', teaches: ['The guild owns the river'] })

  async function world(openingQuest = true) {
    const user = await prisma.user.create({ data: { email: `oq-${Date.now()}-${Math.random()}@test.invalid`, password: 'x' } })
    users.push(user.id)
    const campaign = await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't', openingQuest } })
    made.push(campaign.id)
    const campaignId = campaign.id
    const [dock, hall] = await Promise.all(['Dock', 'Hall'].map((name) => prisma.location.create({ data: { campaignId, name } })))
    await prisma.character.create({ data: { campaignId, userId: user.id, name: 'Ana', stats: {}, locationId: dock.id, currentLocation: 'Dock' } })
    await prisma.nPC.create({ data: { campaignId, name: 'The Duke', importance: 5, locationId: hall.id } })
    const mara = await prisma.nPC.create({ data: { campaignId, name: 'Mara Voss', importance: 2, locationId: dock.id, isDiscovered: false } })
    return { campaignId, mara }
  }
  const prepare = async (campaignId: string) => (await import('../openingQuest')).prepareOpeningQuest(campaignId, undefined, 'scene')

  beforeEach(() => { answer.ok = true; answer.calls = 0; answer.content = draft('Mara Voss') })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await prisma.$disconnect()
  })

  it('has somebody close by ask, once, and lets the party know them', async () => {
    const { campaignId, mara } = await world()
    await prepare(campaignId)
    await prepare(campaignId)
    const quests = await prisma.quest.findMany({ where: { campaignId } })
    expect(quests).toHaveLength(1)
    expect(quests[0]).toMatchObject({ status: 'OFFERED', needKind: 'OPENING', givenByNpcId: mara.id, offeredTurn: null, teaches: ['The guild owns the river'] })
    expect((await prisma.nPC.findUnique({ where: { id: mara.id } }))!.isDiscovered).toBe(true)
    expect(answer.calls).toBe(1)
  })

  it('will not have somebody across the world ask', async () => {
    const { campaignId } = await world()
    answer.content = draft('The Duke')
    await prepare(campaignId)
    expect(await prisma.quest.count({ where: { campaignId } })).toBe(0)
  })

  it('does nothing when it is turned off, and opens without one when it cannot be written', async () => {
    const off = await world(false)
    await prepare(off.campaignId)
    expect(answer.calls).toBe(0)
    const down = await world()
    answer.ok = false
    await prepare(down.campaignId)
    expect(await prisma.quest.count({ where: { campaignId: { in: [off.campaignId, down.campaignId] } } })).toBe(0)
  })
})
