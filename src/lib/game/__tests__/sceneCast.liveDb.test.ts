// Going on when somebody, or everybody, is down (#651), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run sceneCast.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('../turnFollowUps', async (original) => ({ ...(await original<object>()), runFollowUps: vi.fn(async () => undefined) }))
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => null, PusherServer: () => null }))

import { callAIGM, type AIGMRequest } from '@/lib/ai/client'
import { buildUserPrompt } from '@/lib/ai/scenePrompt'
import { isAble, waitsFor } from '../party'
import { resolveScene } from '../sceneResolver'
import { sceneCast } from '../sceneCast'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip
const blob = (name: string, mechanicalEffect: string, deathSaves = 0) =>
  ({ harm: 6, conditions: { conditions: [{ id: 'x', name, category: 'Physical', description: 'x', mechanicalEffect }], permanentInjuries: [], deathSaves } })
const CAPTURED = blob('Captured', 'Cannot act until freed')
const DYING = blob('Critically Dying', 'Cannot act', 2)

describeIfDb('when somebody is down — real database', () => {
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
    return vi.mocked(callAIGM).mock.calls.at(-1)![0] as AIGMRequest
  }
  const now = (id: string) => prisma.character.findUniqueOrThrow({ where: { id } })
  const cast = async () => sceneCast(campaignId, await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } }))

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

  it('wakes somebody taken on their own, as a prisoner who can act', async () => {
    const bo = await person('Bo', CAPTURED)
    await act(bo)
    const asked = await tell({ pc_changes: [{ character_name_or_id: 'Bo', changes: { knowledge_add: [{ key: 'cell', label: 'The cell has no window' }] } }] })
    expect(asked.coming_round).toEqual([{ id: bo.id, name: 'Bo' }])
    expect(asked.action_mechanics).toEqual([])
    const prompt = buildUserPrompt(asked)
    expect(prompt).toContain('THEY ARE DOWN')
    expect(prompt).toContain('Bo comes round in this exchange')

    const after = await now(bo.id)
    expect(after.harm).toBe(5)
    expect(isAble(after)).toBe(true)
    expect(after.conditions).toMatchObject({ conditions: [{ name: 'Captured', mechanicalEffect: 'Not free to go' }] })
  })

  it('leaves somebody dying to the dice', async () => {
    const bo = await person('Bo', DYING)
    await act(bo)
    const asked = await tell()
    expect(asked.coming_round).toEqual([])
    expect(asked.death_saves).toHaveLength(1)
    expect((await now(bo.id)).harm).toBe(6)
  })

  it('goes on without somebody down while another can act, and does not wake them', async () => {
    const ash = await person('Ash')
    const bo = await person('Bo', CAPTURED)
    await prisma.scene.update({ where: { id: sceneId }, data: { participants: { characterIds: [ash.id, bo.id], userIds: [ash.userId, bo.userId], scoped: true } } })
    expect(waitsFor(await cast()).map((c) => c.name)).toEqual(['Ash'])
    await act(ash)
    expect((await tell()).coming_round).toEqual([])
    expect((await now(bo.id)).harm).toBe(6)
  })

  it('leaves out the dead, the departed and anybody in another scene', async () => {
    await person('Ash')
    await person('Cy', { isAlive: false })
    await person('Di', {}, false)
    const ed = await person('Ed')
    await prisma.scene.create({ data: { campaignId, sceneNumber: 2, sceneIntroText: 'Elsewhere.', participants: { characterIds: [ed.id] } } })
    expect((await cast()).map((c) => c.name)).toEqual(['Ash'])
  })
})
