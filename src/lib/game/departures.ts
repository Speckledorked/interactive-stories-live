// A player going out of a campaign, and coming back into it.

import { playerName } from '@/lib/playerName'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { simTurn } from './turnClock'
import { TurnTracker, type TurnOrder } from '@/lib/notifications/turn-tracker'

const ATTEMPTS = 5

export type LeaveResult = 'left' | 'not-a-member' | 'needs-successor' | 'nobody-else' | 'bad-successor'

/**
 * Take somebody out at their own request. The last admin has to name who
 * takes over, and somebody alone has nobody to leave it to. The campaign row
 * is locked, or two admins leaving at once would each count the other.
 */
export async function leaveCampaign(campaignId: string, userId: string, successorId?: string): Promise<LeaveResult> {
  const result = await prisma.$transaction(async (tx): Promise<LeaveResult> => {
    await tx.$queryRaw`SELECT 1 FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`
    const members = await tx.campaignMembership.findMany({ where: { campaignId }, select: { userId: true, role: true } })
    const me = members.find((m) => m.userId === userId)
    if (!me) return 'not-a-member'
    const others = members.filter((m) => m.userId !== userId)
    if (others.length === 0) return 'nobody-else'
    if (me.role === 'ADMIN' && !others.some((m) => m.role === 'ADMIN')) {
      if (!successorId) return 'needs-successor'
      if (!others.some((m) => m.userId === successorId)) return 'bad-successor'
      await tx.campaignMembership.update({ where: { userId_campaignId: { userId: successorId, campaignId } }, data: { role: 'ADMIN' } })
    }
    await tx.campaignMembership.delete({ where: { userId_campaignId: { userId, campaignId } } })
    return 'left'
  })
  if (result !== 'left') return result
  await settleDeparture(campaignId, userId)
  await tellTheAdmins(campaignId, userId, successorId)
  return 'left'
}

/**
 * Once somebody is out, however it happened: nothing waits for them, and the
 * story knows they have gone. Never throws, since the leaving is done.
 */
export async function settleDeparture(campaignId: string, userId: string): Promise<void> {
  const steps = [() => leaveTurnOrders(campaignId, userId), () => leaveScenes(campaignId, userId), () => mark(campaignId, userId, GONE)]
  for (const step of steps) {
    await step().catch((error) => console.error('Could not finish seeing a player out (non-critical):', error))
  }
}

/** Somebody who was here before has come back. Never throws. */
export async function settleReturn(campaignId: string, userId: string): Promise<void> {
  await mark(campaignId, userId, BACK).catch((error) => console.error('Could not record a return (non-critical):', error))
}

const GONE = { title: (who: string) => `${who} goes their own way`, text: (who: string) => `${who} has gone their own way for now.` }
const BACK = { title: (who: string) => `${who} is back`, text: (who: string) => `${who} has come back.` }

async function mark(campaignId: string, userId: string, said: typeof GONE): Promise<void> {
  const [characters, meta] = await Promise.all([
    prisma.character.findMany({ where: { campaignId, userId, isAlive: true }, select: { name: true }, orderBy: { id: 'asc' } }),
    prisma.worldMeta.findUnique({ where: { campaignId }, select: { simulationTurn: true } }),
  ])
  if (characters.length === 0) return
  await prisma.timelineEvent.createMany({
    data: characters.map(({ name }) => ({
      campaignId, title: said.title(name), summaryPublic: said.text(name), turnNumber: simTurn(meta?.simulationTurn ?? 0), visibility: 'PUBLIC' as const,
    })),
  })
}

/** Otherwise the queue stalls on their slot every time it comes round. */
async function leaveTurnOrders(campaignId: string, userId: string): Promise<void> {
  const trackers = await prisma.turnTracker.findMany({ where: { campaignId, sceneId: { not: null } }, select: { sceneId: true, turnOrder: true } })
  for (const { sceneId, turnOrder } of trackers) {
    if (!sceneId || !(turnOrder as unknown as TurnOrder[]).some((p) => p.userId === userId)) continue
    await TurnTracker.removePlayerFromTurn(campaignId, sceneId, userId)
      .catch((error) => console.error('Failed to remove a member from the turn order:', error))
  }
}

async function leaveScenes(campaignId: string, userId: string): Promise<void> {
  const scenes = await prisma.scene.findMany({
    where: { campaignId, status: { in: ['AWAITING_ACTIONS', 'RESOLVING'] } }, select: { id: true }, orderBy: { id: 'asc' },
  })
  if (scenes.length === 0) return
  const mine = (await prisma.character.findMany({ where: { campaignId, userId }, select: { id: true } })).map((c) => c.id)
  for (const { id } of scenes) await leaveScene(campaignId, id, userId, mine)
}

async function leaveScene(campaignId: string, sceneId: string, userId: string, mine: string[]): Promise<void> {
  // Guarded on updatedAt, like joining one: both rewrite the same list.
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const scene = await prisma.scene.findUnique({ where: { id: sceneId } })
    if (!scene || scene.status === 'RESOLVED') return
    const before = scene.participants as { characterIds?: string[]; userIds?: string[]; scoped?: boolean } | null
    const participants = before && {
      ...before,
      characterIds: (before.characterIds ?? []).filter((id) => !mine.includes(id)),
      userIds: (before.userIds ?? []).filter((id) => id !== userId),
    }
    const answerable = scene.status === 'AWAITING_ACTIONS'
    // A scene closed to everyone else can never go on without the last of them.
    const over = answerable && before?.scoped === true && participants!.characterIds.length === 0
    const waitingOn = Array.isArray(scene.waitingOnUsers) ? scene.waitingOnUsers.filter((id) => id !== userId) : null
    const { count } = await prisma.scene.updateMany({
      where: { id: sceneId, updatedAt: scene.updatedAt },
      data: {
        ...(participants ? { participants: participants as Prisma.InputJsonValue } : {}),
        ...(waitingOn ? { waitingOnUsers: waitingOn } : {}),
        ...(over ? { status: 'RESOLVED' as const } : {}),
      },
    })
    if (count === 0) continue
    // One already being answered is left to finish.
    if (!answerable) return
    await prisma.playerAction.deleteMany({ where: { sceneId, userId, status: 'pending' } })
    if (over || scene.isPaused) return
    const { advanceWhenAllHaveActed } = await import('./actionSubmission')
    await advanceWhenAllHaveActed(campaignId, { ...scene, participants: participants as Prisma.JsonValue })
    return
  }
}

async function tellTheAdmins(campaignId: string, userId: string, successorId?: string): Promise<void> {
  try {
    const [who, campaign, admins] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
      prisma.campaign.findUnique({ where: { id: campaignId }, select: { title: true } }),
      prisma.campaignMembership.findMany({ where: { campaignId, role: 'ADMIN' }, select: { userId: true } }),
    ])
    for (const admin of admins) {
      await NotificationService.createNotification({
        type: 'CAMPAIGN_INVITE', userId: admin.userId, campaignId, title: 'A player has left',
        message: `${playerName(who)} left ${campaign?.title ?? 'the campaign'}. Their character stays in the world, and is theirs again if they come back.${admin.userId === successorId ? ' They asked you to run it from here.' : ''}`,
        actionUrl: `/campaigns/${campaignId}?tab=members`,
      })
    }
  } catch (error) {
    console.error('Could not tell the admins a player left (non-critical):', error)
  }
}
