// Ending a scene, and moving on without somebody, through the queue
// (#636, #645), against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run sceneEnding.liveDb

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/ai/client', async (original) => ({ ...(await original<object>()), callAIGM: vi.fn() }))
vi.mock('@/lib/ai/providerCredit', async (original) => ({ ...(await original<object>()), outOfCredit: vi.fn(async () => false) }))
vi.mock('../turnFollowUps', async (original) => ({ ...(await original<object>()), runFollowUps: vi.fn(async () => undefined) }))
vi.mock('../resolutionBilling', () => ({ chargeForSceneResolution: vi.fn(async () => ({ ok: true })) }))
vi.mock('../worldTurn', () => ({ runWorldTurnIfDue: vi.fn(async () => ({ ran: false })) }))
vi.mock('@/lib/jobs/kickInternalWorker', () => ({ kickInternalWorker: vi.fn(async () => undefined), internalJobSecret: () => 's' }))
const trigger = vi.hoisted(() => vi.fn())
vi.mock('@/lib/realtime/pusher-server', () => ({ default: () => ({ trigger }), PusherServer: () => ({ trigger }) }))

import { callAIGM } from '@/lib/ai/client'
import { endScene } from '../sceneEnding'
import { enqueueSceneResolution, MAX_ATTEMPTS, processResolutionJob } from '../resolutionQueue'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip
const LAST = { force: true, ending: true }

describeIfDb('the last turn of a scene — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let campaignId: string, sceneId: string
  let ash: { id: string; userId: string }, bo: { id: string; userId: string }

  const person = async (name: string) => {
    const user = await prisma.user.create({ data: { email: `${name}-${Date.now()}-${Math.random()}@example.com` } })
    made.users.push(user.id)
    await prisma.campaignMembership.create({ data: { userId: user.id, campaignId } })
    return prisma.character.create({ data: { campaignId, userId: user.id, name } })
  }
  const act = (who: typeof ash, exchangeNumber = 0) => prisma.playerAction.create({
    data: { sceneId, userId: who.userId, characterId: who.id, actionText: `${exchangeNumber}`, exchangeNumber },
  })
  const tells = (text: string, meanwhile?: () => Promise<unknown>) => vi.mocked(callAIGM).mockImplementationOnce(async () => {
    await meanwhile?.()
    return { scene_text: text, time_passage: { hours: 0 }, world_updates: {} } as never
  })
  const scene = () => prisma.scene.findUniqueOrThrow({ where: { id: sceneId }, include: { playerActions: true } })
  const jobs = () => prisma.resolutionJob.findMany({ where: { sceneId }, orderBy: { createdAt: 'asc' } })
  const heard = () => trigger.mock.calls.map((c) => c[1])
  const endingAsked = () => vi.mocked(callAIGM).mock.calls.map((c) => (c[0] as { is_scene_ending?: boolean }).is_scene_ending ?? false)

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    campaignId = (await prisma.campaign.create({
      data: { title: 'Endings', aiSystemPrompt: 't', initialWorldSeed: 't', worldMeta: { create: {} } },
    })).id
    made.campaigns.push(campaignId)
    ash = await person('Ash')
    bo = await person('Bo')
    sceneId = (await prisma.scene.create({
      data: {
        campaignId, sceneNumber: 1, sceneIntroText: 'A road.', currentExchange: 0,
        participants: { characterIds: [ash.id, bo.id], userIds: [ash.userId, bo.userId] },
        exchangeState: { playersActed: [ash.id], exchangeNumber: 0, isComplete: false, complexity: 'simple', actionsThisExchange: 1 },
      },
    })).id
  })

  afterEach(() => { vi.unstubAllEnvs() })

  afterAll(async () => {
    await prisma.resolutionJob.deleteMany({ where: { campaignId: { in: made.campaigns } } })
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('moves on without somebody when the host says so, even if a turn was queued already', async () => {
    await act(ash)
    const { jobId } = await enqueueSceneResolution(campaignId, sceneId)
    expect((await processResolutionJob(jobId)).status).toBe('retry_scheduled')
    expect(callAIGM).not.toHaveBeenCalled()

    expect(await enqueueSceneResolution(campaignId, sceneId, { force: true })).toEqual({ jobId, deduped: true })
    tells('Ash goes on alone.')
    expect((await processResolutionJob(jobId)).status).toBe('completed')
    expect(await scene()).toMatchObject({ sceneResolutionText: 'Ash goes on alone.', status: 'AWAITING_ACTIONS' })
    expect(heard()).not.toContain('scene:ended')
  })

  it('tells the last turn, then closes', async () => {
    await act(ash)
    const { jobId } = await enqueueSceneResolution(campaignId, sceneId, LAST)
    tells('The road ends.')
    await processResolutionJob(jobId)
    expect(await scene()).toMatchObject({ sceneResolutionText: 'The road ends.', status: 'RESOLVED', playerActions: [{ status: 'resolved' }] })
    expect(endingAsked()).toEqual([true])
    expect(heard().filter((e) => e === 'scene:ended')).toHaveLength(1)
  })

  it('stays open when the last turn cannot be told', async () => {
    await act(ash)
    const { jobId } = await enqueueSceneResolution(campaignId, sceneId, LAST)
    vi.mocked(callAIGM).mockRejectedValue(new Error('no answer'))
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      expect((await processResolutionJob(jobId)).status).toBe(i < MAX_ATTEMPTS ? 'retry_scheduled' : 'failed')
    }
    vi.mocked(callAIGM).mockReset()
    expect(await scene()).toMatchObject({ status: 'AWAITING_ACTIONS', playerActions: [{ status: 'pending' }] })
    expect(heard()).toContain('scene:resolution-failed')
    expect(heard()).not.toContain('scene:ended')
  })

  it('closes after the turn being told when it is asked for, without another', async () => {
    await act(ash)
    await act(bo)
    const { jobId } = await enqueueSceneResolution(campaignId, sceneId, { force: true })
    tells('They walk on.', () => enqueueSceneResolution(campaignId, sceneId, LAST))
    await processResolutionJob(jobId)
    expect(callAIGM).toHaveBeenCalledTimes(1)
    expect(await jobs()).toHaveLength(1)
    expect((await scene()).status).toBe('RESOLVED')
    expect(heard()).toContain('scene:ended')
  })

  it('answers whoever acted while the last turn was being told before it closes', async () => {
    await act(ash)
    const { jobId } = await enqueueSceneResolution(campaignId, sceneId, LAST)
    tells('Ash stops.', () => act(bo))
    await processResolutionJob(jobId)
    expect((await scene()).status).toBe('AWAITING_ACTIONS')

    const next = (await jobs())[1]
    expect(next).toMatchObject({ status: 'PENDING', ...LAST })
    tells('Bo stops too.')
    await processResolutionJob(next.id)
    const over = await scene()
    expect(over).toMatchObject({ status: 'RESOLVED', sceneResolutionText: 'Ash stops.\n\n---\n\nBo stops too.' })
    expect(over.playerActions.every((a) => a.status === 'resolved')).toBe(true)
    expect(await jobs()).toHaveLength(2)
  })

  it('closes with something unanswered only when it is paused', async () => {
    await act(ash)
    expect(await endScene(campaignId, sceneId)).toBe(false)
    expect((await scene()).status).toBe('AWAITING_ACTIONS')
    await prisma.scene.update({ where: { id: sceneId }, data: { isPaused: true } })
    expect(await endScene(campaignId, sceneId)).toBe(true)
    expect((await scene()).status).toBe('RESOLVED')
  })
})
