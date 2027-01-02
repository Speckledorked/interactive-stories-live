// src/lib/game/__tests__/actionSubmission.test.ts
// submitPlayerAction's "has the whole party acted" gate. Focused on the
// membership-filtering fix: a removed/banned member's Character row is
// never touched (removing someone shouldn't narratively kill their
// character), so without filtering by active CampaignMembership, a
// departed player's still-"alive" character would count as required
// forever — nobody left who could ever submit that action, silently
// stalling the scene until a GM manually force-resolved it.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    scene: { findMany: vi.fn(async () => []), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    playerAction: { create: vi.fn(), findMany: vi.fn() },
    character: { findMany: vi.fn() },
  },
}))
vi.mock('@/lib/realtime/pusher-server', () => ({ PusherServer: vi.fn(() => null) }))
vi.mock('@/lib/analytics/events', () => ({ recordEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/game/exchange-manager', () => ({
  ExchangeManager: vi.fn().mockImplementation(() => ({ recordAction: vi.fn().mockResolvedValue(undefined) })),
}))
vi.mock('@/lib/game/resolutionQueue', () => ({ enqueueSceneResolution: vi.fn().mockResolvedValue(undefined) }))

import { prisma } from '@/lib/prisma'
import { submitPlayerAction, type SceneParticipants } from '../actionSubmission'
import { enqueueSceneResolution } from '../resolutionQueue'

function makeScene(overrides: Record<string, unknown> = {}) {
  return {
    id: 'scene1',
    campaignId: 'camp1',
    currentExchange: 0,
    updatedAt: new Date(),
    participants: { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false },
    ...overrides,
  } as any
}

const baseAction = {
  id: 'action1',
  sceneId: 'scene1',
  character: { id: 'charA', name: 'Kess' },
  user: { id: 'userA', email: 'a@test.com' },
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(prisma.playerAction.create as any).mockResolvedValue(baseAction)
  ;(prisma.scene.update as any).mockResolvedValue({})
})

describe('submitPlayerAction — active-membership filtering (open scene)', () => {
  it('does not resolve while an active member has not yet submitted', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([{ userId: 'userA' }, { userId: 'userB' }])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    expect(enqueueSceneResolution).not.toHaveBeenCalled()
    expect(prisma.scene.update).toHaveBeenCalledWith({ where: { id: 'scene1' }, data: { waitingOnUsers: ['userB'] } })
  })

  it('resolves once every ACTIVE member has submitted, even with other members still pending', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([{ userId: 'userA' }, { userId: 'userB' }])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }, { userId: 'userB' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })

  it("asks only for characters whose player is still in the campaign", async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([{ userId: 'userA' }])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    expect(prisma.character.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isAlive: true, user: { campaignMemberships: { some: { campaignId: 'camp1' } } } }),
    }))
    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })
})

describe('submitPlayerAction — Taken-Out characters do not block an open scene (#278)', () => {
  it('resolves on the able character alone when the other living character is Taken Out (harm 6)', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([
      { userId: 'userA', harm: 1, conditions: null },
      { userId: 'userB', harm: 6, conditions: null }, // Taken Out — isAlive stays true, but cannot act
    ])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    // userB is still alive but Taken Out, so is no longer "required" —
    // the scene resolves on userA's action alone instead of stalling
    // forever waiting for an action userB is structurally forbidden from
    // submitting.
    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })

  it('also excludes a living character under an incapacitating condition below harm 6, not just Taken Out', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([
      { userId: 'userA', harm: 1, conditions: null },
      { userId: 'userB', harm: 2, conditions: { conditions: [{ id: 'c1', name: 'Bound', mechanicalEffect: 'Cannot take actions' }] } },
    ])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })

  it('still waits on an ordinary living character who is simply not Taken Out', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([
      { userId: 'userA', harm: 1, conditions: null },
      { userId: 'userB', harm: 0, conditions: null },
    ])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])

    const participants: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: false }
    await submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene(), participants)

    expect(enqueueSceneResolution).not.toHaveBeenCalled()
    expect(prisma.scene.update).toHaveBeenCalledWith({ where: { id: 'scene1' }, data: { waitingOnUsers: ['userB'] } })
  })
})

describe('submitPlayerAction — a scene set for particular characters', () => {
  const scoped: SceneParticipants = { characterIds: ['charA', 'charB'], userIds: ['userA', 'userB'], scoped: true }
  const submit = () => submitPlayerAction('camp1', 'userA', 'charA', 'I look around.', makeScene({ participants: scoped }), scoped)

  it('waits only for those characters, and only if their player is still here', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([{ userId: 'userA' }])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])
    await submit()
    expect(prisma.character.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['charA', 'charB'] }, user: { campaignMemberships: { some: { campaignId: 'camp1' } } } }),
    }))
    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })

  it('does not wait for one who is down', async () => {
    ;(prisma.character.findMany as any).mockResolvedValue([{ userId: 'userA', harm: 0 }, { userId: 'userB', harm: 6 }])
    ;(prisma.playerAction.findMany as any).mockResolvedValue([{ userId: 'userA' }])
    await submit()
    expect(enqueueSceneResolution).toHaveBeenCalledWith('camp1', 'scene1')
  })
})
