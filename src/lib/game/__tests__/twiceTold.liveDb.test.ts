// One character reported twice in a turn (#655), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run twiceTold.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('../turnFollowUps', async (original) => ({ ...(await original<object>()), runFollowUps: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => null, PusherServer: () => null }))

import { callAIGM } from '@/lib/ai/client'
import { resolveScene } from '../sceneResolver'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('somebody reported twice in one turn — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let campaignId: string, sceneId: string

  const person = async (name: string, over: object = {}, member = true) => {
    const user = await prisma.user.create({ data: { email: `${name}-${Date.now()}-${Math.random()}@example.com` } })
    made.users.push(user.id)
    if (member) await prisma.campaignMembership.create({ data: { userId: user.id, campaignId } })
    return prisma.character.create({ data: { campaignId, userId: user.id, name, ...over } })
  }
  const act = (who: { id: string; userId: string }) => prisma.playerAction.create({
    data: { sceneId, userId: who.userId, characterId: who.id, actionText: 'My sister’s face.', exchangeNumber: 0 },
  })
  const tell = async (world_updates: object = {}) => {
    vi.mocked(callAIGM).mockResolvedValueOnce({ scene_text: 'Told.', time_passage: { hours: 0 }, world_updates } as never)
    await resolveScene(campaignId, sceneId)

  }
  const now = (id: string) => prisma.character.findUniqueOrThrow({ where: { id } })

  beforeEach(async () => {
    vi.mocked(callAIGM).mockReset()
    campaignId = (await prisma.campaign.create({
      data: { title: 'Down', aiSystemPrompt: 't', initialWorldSeed: 't', worldMeta: { create: {} } },
    })).id
    made.campaigns.push(campaignId)
    sceneId = (await prisma.scene.create({
      data: { campaignId, sceneNumber: 1, sceneIntroText: 'A road.', currentExchange: 0 },
    })).id
  })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('counts both, by name and by id', async () => {
    const ash = await person('Ash')
    await act(ash)
    await tell({ pc_changes: [
      { character_name_or_id: 'Ash', changes: {
        harm_damage: 2, conditions_add: [{ name: 'Soaked', category: 'Physical', description: 'Wet through.' }], knowledge_add: [{ key: 'one', label: 'One thing' }],
      } },
      { character_name_or_id: ash.id, changes: {
        harm_damage: 1, conditions_add: [{ name: 'Shaken', category: 'Emotional', description: 'Badly.' }], knowledge_add: [{ key: 'two', label: 'Another' }],
      } },
    ] })
    const after = await now(ash.id)
    expect(after.harm).toBe(3)
    expect((after.conditions as { conditions: { name: string }[] }).conditions.map((c) => c.name)).toEqual(['Soaked', 'Shaken'])
    expect((after.knownConcepts as { concepts: { key: string }[] }).concepts.map((c) => c.key).sort()).toEqual(['one', 'two'])
  })
})
