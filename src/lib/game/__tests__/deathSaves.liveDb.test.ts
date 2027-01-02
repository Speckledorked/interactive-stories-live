// Somebody dying, through whole turns (#637), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run deathSaves.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

const classify = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/classification', async (original) => ({
  ...(await original<object>()),
  CLASSIFICATION_PROVIDERS: [{ name: 'test', isConfigured: () => true, classify }],
}))
vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('../turnFollowUps', async (original) => ({ ...(await original<object>()), runFollowUps: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => null, PusherServer: () => null }))

import { callAIGM, type AIGMRequest } from '@/lib/ai/client'
import { resolveScene } from '../sceneResolver'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('somebody dying — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let campaignId: string, sceneId: string
  let ash: { id: string; userId: string }, bo: { id: string; userId: string }

  const person = async (name: string, over: object = {}) => {
    const user = await prisma.user.create({ data: { email: `${name}-${Date.now()}-${Math.random()}@example.com` } })
    made.users.push(user.id)
    await prisma.campaignMembership.create({ data: { userId: user.id, campaignId } })
    return prisma.character.create({ data: { campaignId, userId: user.id, name, ...over } })
  }
  const act = (actionText: string) => prisma.playerAction.create({
    data: { sceneId, userId: ash.userId, characterId: ash.id, actionText, exchangeNumber: 0 },
  })
  const reads = (entry: object) => classify.mockResolvedValue({
    model: 'test', content: JSON.stringify({ classifications: [{ action_index: 0, move_name: 'no_roll', ...entry }] }), usage: {},
  })
  const tells = (world_updates: object = {}) => vi.mocked(callAIGM).mockResolvedValueOnce(
    { scene_text: 'Told.', time_passage: { hours: 0 }, world_updates } as never)
  const told = (call = 0) => (vi.mocked(callAIGM).mock.calls[call][0] as AIGMRequest).death_saves
  const rolls = () => prisma.diceRoll.findMany({ where: { sceneId, rollType: 'death_save' } })

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(callAIGM).mockReset()
    campaignId = (await prisma.campaign.create({
      data: { title: 'Dying', aiSystemPrompt: 't', initialWorldSeed: 't', worldMeta: { create: {} } },
    })).id
    made.campaigns.push(campaignId)
    ash = await person('Ash')
    bo = await person('Bo', {
      harm: 6,
      conditions: { conditions: [{ id: 'd', name: 'Critically Dying', category: 'Physical', description: 'x', mechanicalEffect: 'Cannot act' }], permanentInjuries: [], deathSaves: 2 },
    })
    sceneId = (await prisma.scene.create({
      data: { campaignId, sceneNumber: 1, sceneIntroText: 'A road.', currentExchange: 0, exchangeState: { playersActed: [ash.id], exchangeNumber: 0, isComplete: false, complexity: 'simple', actionsThisExchange: 1 } },
    })).id
  })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('is rolled, told and applied as rolled, with the help counted', async () => {
    await act('I press my cloak to the wound.')
    reads({ tends_to: 'Bo' })
    tells({ pc_changes: [{ character_name_or_id: 'Bo', changes: { harm_healing: 3, death_save_result: 'success' } }] })
    await resolveScene(campaignId, sceneId, true)

    expect(classify.mock.calls[0][0]).toContain('these dying people alive (Bo)')
    const [save] = told()!
    expect(save).toMatchObject({ characterId: bo.id, help: 2, helpers: ['Ash'] })
    expect(await rolls()).toMatchObject([{ characterId: bo.id, total: save.total, receipt: save }])
    const after = await prisma.character.findUniqueOrThrow({ where: { id: bo.id } })
    expect(after.harm).toBe(6)
    expect(after.isAlive).toBe(save.result !== 'dead')
    expect((after.conditions as { conditions: { name: string }[] }).conditions.map((c) => c.name)).toEqual(
      [{ steadied: 'Stabilized', holding: 'Critically Dying', slipping: 'Critically Dying', dead: 'Deceased' }[save.result]])
    expect((after.conditions as { deathSaves: number }).deathSaves).toBe(save.deathSaves)
  })

  it('keeps the same roll when the turn is told again', async () => {
    await act('I watch.')
    reads({})
    vi.mocked(callAIGM).mockRejectedValueOnce(new Error('no answer'))
    await expect(resolveScene(campaignId, sceneId, true)).rejects.toThrow('no answer')
    expect((await prisma.character.findUniqueOrThrow({ where: { id: bo.id } })).isAlive).toBe(true)
    tells()
    await resolveScene(campaignId, sceneId, true)
    expect(told(1)).toEqual(told(0))
    expect(await rolls()).toHaveLength(1)
  })

  it('leaves out somebody dying in another scene', async () => {
    await prisma.scene.create({ data: { campaignId, sceneNumber: 2, sceneIntroText: 'Elsewhere.', participants: { characterIds: [bo.id] } } })
    await act('I walk.')
    reads({})
    tells()
    await resolveScene(campaignId, sceneId, true)
    expect(told()).toEqual([])
    expect(await rolls()).toEqual([])
  })
})
