// A scene leaves alone whoever is not in it (#639), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run reach.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('../turnFollowUps', async (original) => ({ ...(await original<object>()), runFollowUps: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => null, PusherServer: () => null }))

import { callAIGM } from '@/lib/ai/client'
import { resolveScene } from '../sceneResolver'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('who a scene reaches — real database', () => {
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

  it('touches nobody who is elsewhere or has left, in an open scene or a scoped one', async () => {
    const ash = await person('Ash')
    const bo = await person('Bo', { currentLocation: 'Home' })
    const cy = await person('Cy', { currentLocation: 'Home' }, false)
    const dead = await person('Dee', { isAlive: false, inventory: { items: [{ id: 'ring', name: 'Ring', quantity: 1, tags: [] }] } })
    await prisma.scene.create({ data: { campaignId, sceneNumber: 2, sceneIntroText: 'Elsewhere.', participants: { characterIds: [bo.id] } } })
    const blow = { changes: { harm_damage: 2, location: 'The cells' } }
    const world = { pc_changes: [
      { character_name_or_id: 'Ash', ...blow }, { character_name_or_id: 'Bo', ...blow }, { character_name_or_id: 'Cy', ...blow },
      { character_name_or_id: 'Dee', changes: { inventory_changes: { items_remove: ['Ring'] } } },
    ] }
    const check = async () => {
      expect(await now(ash.id)).toMatchObject({ harm: 2, currentLocation: 'The cells' })
      expect(await now(bo.id)).toMatchObject({ harm: 0, currentLocation: 'Home' })
      expect(await now(cy.id)).toMatchObject({ harm: 0, currentLocation: 'Home' })
    }
    await act(ash)
    await tell(structuredClone(world))
    await check()
    expect((await now(dead.id)).inventory).toMatchObject({ items: [] })

    await prisma.character.update({ where: { id: ash.id }, data: { harm: 0 } })
    sceneId = (await prisma.scene.create({
      data: { campaignId, sceneNumber: 3, sceneIntroText: 'A road.', currentExchange: 0, participants: { scoped: true, characterIds: [ash.id] } },
    })).id
    await act(ash)
    await tell(structuredClone(world))
    await check()
  })
})
