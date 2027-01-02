// A turn reaches the world once (#635), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run resolvedTurn.liveDb

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('@/lib/ai/memoryCreation', async (original) => ({ ...(await original<object>()), createSceneMemory: vi.fn(async () => undefined) }))
vi.mock('@/lib/ai/npcVoices', async (original) => ({ ...(await original<object>()), giveVoices: vi.fn(async () => undefined) }))
vi.mock('../stubEnrichment', () => ({ enrichStubNPCs: vi.fn(async () => undefined), enrichStubFactions: vi.fn(async () => undefined) }))
vi.mock('../consequences', () => ({ extractAndApplyConsequences: vi.fn(async () => undefined) }))
vi.mock('../resolvedTurn', async (original) => {
  const real = await original<typeof import('../resolvedTurn')>()
  return { ...real, beginStep: vi.fn(real.beginStep), keepStory: vi.fn(real.keepStory) }
})

import { callAIGM } from '@/lib/ai/client'
import { createSceneMemory } from '@/lib/ai/memoryCreation'
import { extractAndApplyConsequences } from '../consequences'
import { resolveActionMechanics } from '../resolution'
import { resolveScene } from '../sceneResolver'
import { keepStory, beginStep } from '../resolvedTurn'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('saving a turn — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let campaignId: string, sceneId: string, characterId: string, userId: string

  const story = (text: string) => ({
    scene_text: text,
    time_passage: { hours: 2 },
    world_updates: { pc_changes: [{ character_name_or_id: 'Ash', changes: { harm_damage: 1, resource_changes: { gold_delta: 10 } } }] },
  }) as never

  const now = async () => {
    const [character, scene, meta, turns] = await Promise.all([
      prisma.character.findUniqueOrThrow({ where: { id: characterId } }),
      prisma.scene.findUniqueOrThrow({ where: { id: sceneId }, include: { playerActions: true } }),
      prisma.worldMeta.findUniqueOrThrow({ where: { campaignId } }),
      prisma.resolvedTurn.findMany({ where: { sceneId } }),
    ])
    return {
      harm: character.harm, gold: (character.resources as { gold: number }).gold,
      told: scene.sceneResolutionText, status: scene.status, exchange: scene.currentExchange,
      actions: scene.playerActions.map((a) => a.status),
      turn: meta.currentTurnNumber, hours: meta.totalElapsedGameHours, banked: meta.hoursSinceWorldTurn,
      turns: turns.map((t) => ({ exchange: t.exchangeNumber, finished: t.finishedAt !== null, kept: t.story !== null })),
    }
  }
  const before = {
    harm: 0, gold: 5, told: null, status: 'AWAITING_ACTIONS', exchange: 0, actions: ['pending'], turn: 0, hours: 0, banked: 0, turns: [],
  }
  const after = (told: string) => ({
    harm: 1, gold: 15, told, status: 'AWAITING_ACTIONS', exchange: 1, actions: ['resolved'], turn: 1, hours: 2, banked: 2,
    turns: [{ exchange: 0, finished: true, kept: false }],
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    const user = await prisma.user.create({ data: { email: `turn-${Date.now()}-${Math.random()}@example.com` } })
    userId = user.id
    made.users.push(userId)
    campaignId = (await prisma.campaign.create({
      data: {
        title: 'Turns', aiSystemPrompt: 't', initialWorldSeed: 't',
        worldMeta: { create: { currentTurnNumber: 0 } },
        memberships: { create: { userId } },
      },
    })).id
    made.campaigns.push(campaignId)
    characterId = (await prisma.character.create({
      data: { campaignId, userId, name: 'Ash', harm: 0, resources: { gold: 5, contacts: [] } },
    })).id
    sceneId = (await prisma.scene.create({
      data: {
        campaignId, sceneNumber: 1, sceneIntroText: 'A road.', currentExchange: 0,
        participants: { characterIds: [characterId], userIds: [userId] },
        exchangeState: { playersActed: [characterId], exchangeNumber: 0, isComplete: false, complexity: 'simple', actionsThisExchange: 1 },
        playerActions: { create: { userId, characterId, actionText: 'I walk on.', exchangeNumber: 0 } },
      },
    })).id
  })

  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('saves everything a turn did together', async () => {
    vi.mocked(callAIGM).mockResolvedValueOnce(story('A stone turns underfoot and Ash goes down.'))
    expect(await now()).toEqual(before)
    await resolveScene(campaignId, sceneId)
    expect(await now()).toEqual(after('A stone turns underfoot and Ash goes down.'))
    expect(await prisma.campaignLog.count({ where: { campaignId } })).toBe(1)
  })

  it('finishes a saved turn that died, without telling it again', async () => {
    vi.mocked(callAIGM).mockResolvedValueOnce(story('The first telling.')).mockResolvedValue(story('The second telling.'))
    const real = vi.mocked(beginStep).getMockImplementation()!
    vi.mocked(beginStep).mockImplementation(async (id, name) => {
      if (name === 'growth') throw new Error('the database went away')
      return real(id, name)
    })
    await expect(resolveScene(campaignId, sceneId)).rejects.toThrow('went away')
    expect(await now()).toEqual({ ...after('The first telling.'), turns: [{ exchange: 0, finished: false, kept: true }] })
    expect(createSceneMemory).not.toHaveBeenCalled()

    vi.mocked(beginStep).mockImplementation(real)
    await resolveScene(campaignId, sceneId)
    expect(await now()).toEqual(after('The first telling.'))
    expect(callAIGM).toHaveBeenCalledTimes(1)
    expect(extractAndApplyConsequences).toHaveBeenCalledTimes(1)
    expect(createSceneMemory).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createSceneMemory).mock.calls[0][0].sceneResolutionText).toBe('The first telling.')
  })

  it('does not fail for want of players who have yet to act in the next one', async () => {
    vi.mocked(callAIGM).mockResolvedValueOnce(story('The first telling.'))
    const real = vi.mocked(beginStep).getMockImplementation()!
    vi.mocked(beginStep).mockRejectedValueOnce(new Error('the database went away'))
    await expect(resolveScene(campaignId, sceneId)).rejects.toThrow('went away')
    vi.mocked(beginStep).mockImplementation(real)

    const other = await prisma.user.create({ data: { email: `other-${Date.now()}-${Math.random()}@example.com` } })
    made.users.push(other.id)
    const bo = await prisma.character.create({ data: { campaignId, userId: other.id, name: 'Bo' } })
    await prisma.scene.update({
      where: { id: sceneId },
      data: {
        participants: { characterIds: [characterId, bo.id], userIds: [userId, other.id] },
        playerActions: { create: { userId, characterId, actionText: 'I get up.', exchangeNumber: 1 } },
      },
    })
    await resolveScene(campaignId, sceneId)
    expect(callAIGM).toHaveBeenCalledTimes(1)
    expect((await now()).turns).toEqual([{ exchange: 0, finished: true, kept: false }])
  })

  it('keeps an action sent while the turn was being written for the next one', async () => {
    vi.mocked(callAIGM).mockImplementationOnce(async () => {
      await prisma.playerAction.create({ data: { sceneId, userId, characterId, actionText: 'I call out.', exchangeNumber: 0 } })
      return story('The first telling.')
    })
    await resolveScene(campaignId, sceneId)
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId }, include: { playerActions: { orderBy: { createdAt: 'asc' } } } })
    expect(scene.playerActions.map((a) => [a.actionText, a.status, a.exchangeNumber])).toEqual([
      ['I walk on.', 'resolved', 0], ['I call out.', 'pending', 1],
    ])
    expect(scene.exchangeState).toMatchObject({ exchangeNumber: 1, playersActed: [characterId], actionsThisExchange: 1 })
  })

  it('leaves no trace of a turn that could not be saved', async () => {
    vi.mocked(callAIGM).mockResolvedValueOnce(story('The first telling.')).mockResolvedValueOnce(story('The second telling.'))
    vi.mocked(keepStory).mockRejectedValueOnce(new Error('the save failed'))
    await expect(resolveScene(campaignId, sceneId)).rejects.toThrow('the save failed')
    expect(await now()).toEqual(before)

    await resolveScene(campaignId, sceneId)
    expect(await now()).toEqual(after('The second telling.'))
  })

  it('lets only one of two attempts save', async () => {
    let told = 0
    let both: () => void
    const ready = new Promise<void>((resolve) => { both = resolve })
    vi.mocked(callAIGM).mockImplementation(async () => {
      const n = ++told
      if (n === 2) both()
      await ready
      return story(`Telling ${n}.`)
    })
    await Promise.all([resolveScene(campaignId, sceneId), resolveScene(campaignId, sceneId)])
    expect(told).toBe(2)
    const result = await now()
    expect(result.told).toMatch(/^Telling [12]\.$/)
    expect(result).toEqual(after(result.told!))
  })

  it('does not save an attempt that has run out of time', async () => {
    const wait = setTimeout
    let answer!: (value: never) => void
    vi.mocked(callAIGM).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const attempt = expect(resolveScene(campaignId, sceneId)).rejects.toThrow('timed out')
    while (vi.mocked(callAIGM).mock.calls.length === 0) await new Promise((r) => wait(r, 20))
    vi.advanceTimersByTime(150_000)
    await attempt
    vi.useRealTimers()

    answer(story('Too late.'))
    await new Promise((r) => wait(r, 1500))
    expect(await now()).toEqual(before)
  })

  it('keeps the dice of a turn that is told again', async () => {
    const action = await prisma.playerAction.findFirstOrThrow({ where: { sceneId } })
    const receipt = { actionId: action.id, characterId, moveName: 'Brave It', outcome: 'miss', dice: [1, 2], total: 3 }
    const roll = await prisma.diceRoll.create({
      data: { campaignId, sceneId, characterId, userId, rollType: 'move', dice: [1, 2], total: 3, outcome: 'miss', receipt },
    })
    await prisma.playerAction.update({ where: { id: action.id }, data: { rollMade: roll.id } })
    const again = await resolveActionMechanics(campaignId, sceneId, [action])
    expect(again).toEqual({ mechanics: [receipt], classificationUnavailable: false, tending: [] })
    expect(await prisma.diceRoll.count({ where: { sceneId } })).toBe(1)
  })
})
