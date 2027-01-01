// Leaving a campaign, against a real database: the lock, the membership
// filter and the scene hand-off are all things a mock would only agree with.
//
//   RUN_DB_TESTS=1 npx vitest run departures.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/game/resolutionQueue', () => ({ enqueueSceneResolution: vi.fn() }))

import { enqueueSceneResolution } from '@/lib/game/resolutionQueue'
import { leaveCampaign, settleReturn } from '../departures'
import { played, theDeparted } from '../present'
import { NotificationService } from '@/lib/notifications/notification-service'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('leaving a campaign — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let n = 0
  let campaignId: string
  let ada: string, bo: string, cy: string
  let pcs: Record<string, string>

  const join = (userId: string, role: 'ADMIN' | 'PLAYER') => prisma.campaignMembership.create({ data: { userId, campaignId, role } })
  const scene = (participants: string[] | null, scoped = false, status: 'AWAITING_ACTIONS' | 'RESOLVING' = 'AWAITING_ACTIONS') =>
    prisma.scene.create({
      data: {
        campaignId, sceneNumber: ++n, sceneIntroText: 'x', status, currentExchange: 0,
        ...(participants ? { participants: { characterIds: participants.map((u) => pcs[u]), userIds: participants, scoped } } : {}),
      },
    })
  const act = (sceneId: string, userId: string) =>
    prisma.playerAction.create({ data: { sceneId, userId, characterId: pcs[userId], actionText: 'I wait.', exchangeNumber: 0 } })
  const read = (id: string) => prisma.scene.findUniqueOrThrow({ where: { id }, include: { playerActions: true } })

  beforeEach(async () => {
    vi.clearAllMocks()
    campaignId = (await prisma.campaign.create({ data: { title: 'Leaving', aiSystemPrompt: 't', initialWorldSeed: 't', worldMeta: { create: {} } } })).id
    made.campaigns.push(campaignId)
    const users = await Promise.all(['ada', 'bo', 'cy'].map((u) => prisma.user.create({ data: { email: `${u}-${Date.now()}-${Math.random()}@example.com` } })))
    ;[ada, bo, cy] = users.map((u) => u.id)
    made.users.push(ada, bo, cy)
    await join(ada, 'ADMIN')
    await join(bo, 'PLAYER')
    await join(cy, 'PLAYER')
    pcs = {}
    for (const [userId, name] of [[ada, 'Ada'], [bo, 'Bo'], [cy, 'Cy']]) {
      pcs[userId] = (await prisma.character.create({ data: { campaignId, userId, name } })).id
    }
  })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('leaves the character behind, out of play, and gives them back on return', async () => {
    expect(await leaveCampaign(campaignId, bo)).toBe('left')
    expect((await prisma.character.findUniqueOrThrow({ where: { id: pcs[bo] } })).isAlive).toBe(true)
    const here = async () => (await prisma.character.findMany({ where: { campaignId, ...played(campaignId) }, orderBy: { name: 'asc' } })).map((c) => c.name)
    expect(await here()).toEqual(['Ada', 'Cy'])
    expect(await theDeparted(campaignId)).toEqual(['Bo'])

    await join(bo, 'PLAYER')
    await settleReturn(campaignId, bo)
    expect(await here()).toEqual(['Ada', 'Bo', 'Cy'])
    expect(await theDeparted(campaignId)).toEqual([])
    const told = await prisma.timelineEvent.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } })
    expect(told.map((e) => e.title)).toEqual(['Bo goes their own way', 'Bo is back'])
    expect(await prisma.notification.count({ where: { userId: ada, campaignId, title: 'A player has left' } })).toBe(1)
  })

  it('makes the last admin choose, and refuses somebody alone', async () => {
    expect(await leaveCampaign(campaignId, ada)).toBe('needs-successor')
    expect(await leaveCampaign(campaignId, ada, 'nobody')).toBe('bad-successor')
    expect(await leaveCampaign(campaignId, ada, ada)).toBe('bad-successor')
    expect(await leaveCampaign(campaignId, ada, cy)).toBe('left')
    expect((await prisma.campaignMembership.findMany({ where: { campaignId, role: 'ADMIN' } })).map((m) => m.userId)).toEqual([cy])
    expect(await leaveCampaign(campaignId, ada)).toBe('not-a-member')
    await leaveCampaign(campaignId, bo)
    expect(await leaveCampaign(campaignId, cy)).toBe('nobody-else')
  })

  it('never leaves a campaign without an admin when two go at once', async () => {
    await prisma.campaignMembership.updateMany({ where: { campaignId, userId: bo }, data: { role: 'ADMIN' } })
    const results = await Promise.all([leaveCampaign(campaignId, ada), leaveCampaign(campaignId, bo)])
    expect(results.sort()).toEqual(['left', 'needs-successor'])
  })

  it('answers a scene that was only waiting for them, and takes back their own turn', async () => {
    const open = await scene([ada, bo, cy])
    await act(open.id, ada)
    await act(open.id, bo)
    await leaveCampaign(campaignId, bo)
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
    let after = await read(open.id)
    expect(after.playerActions.map((a) => a.userId)).toEqual([ada])
    expect(after.participants).toMatchObject({ userIds: [ada, cy], characterIds: [pcs[ada], pcs[cy]] })
    expect(after.waitingOnUsers).toEqual([cy])

    await leaveCampaign(campaignId, cy)
    expect(enqueueSceneResolution).toHaveBeenCalledWith(campaignId, open.id)
    after = await read(open.id)
    expect(after.status).toBe('AWAITING_ACTIONS')
  })

  it('closes a scene that was theirs alone, and lets one being answered finish', async () => {
    const alone = await scene([bo], true)
    const busy = await scene([ada, bo], true, 'RESOLVING')
    await act(busy.id, bo)
    await leaveCampaign(campaignId, bo)
    expect((await read(alone.id)).status).toBe('RESOLVED')
    const after = await read(busy.id)
    expect(after).toMatchObject({ status: 'RESOLVING', participants: { userIds: [ada] } })
    expect(after.playerActions).toHaveLength(1)
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
  })

  it('stops telling them news of a world they have left', async () => {
    await leaveCampaign(campaignId, bo)
    for (const userId of [ada, bo]) await NotificationService.createNotification({ type: 'WORLD_EVENT', userId, campaignId, title: 'News', message: 'x' })
    expect((await prisma.notification.findMany({ where: { campaignId, title: 'News' } })).map((x) => x.userId)).toEqual([ada])
  })
})
