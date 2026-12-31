// Telling a player who leads a faction what its people have put to them, and
// telling them when they no longer lead it.
//
// Best effort, after the turn: nothing in the simulation waits on it.

import { prisma } from '@/lib/prisma'
import { describePetition } from '@/lib/game/laws'
import type { WorldChange } from '@/lib/game/tick/types'
import { NotificationService } from './notification-service'

export async function tellLeaders(campaignId: string, changes: WorldChange[]): Promise<void> {
  try {
    const waiting = await prisma.factionMatter.findMany({
      where: { outcome: null, leaderToldAt: null, faction: { campaignId, leaderCharacterId: { not: null } } },
      include: { npc: { select: { name: true } }, faction: { select: { name: true, leaderCharacter: { select: { id: true, userId: true } } } } },
    })
    for (const matter of waiting) {
      const leader = matter.faction.leaderCharacter!
      const { count } = await prisma.factionMatter.updateMany({ where: { id: matter.id, leaderToldAt: null }, data: { leaderToldAt: new Date() } })
      if (count === 0) continue
      const challenge = matter.kind === 'CHALLENGE'
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: leader.userId, campaignId, priority: challenge ? 'HIGH' : 'NORMAL',
        title: challenge ? `${matter.npc.name} wants ${matter.faction.name}` : `${matter.npc.name} has a request`,
        message: challenge
          ? `They mean to lead ${matter.faction.name} instead of you. Decide what to do about it.`
          : `They ask for ${describePetition(matter.law!, matter.repeal)}. ${matter.faction.name} is waiting for your answer.`,
        actionUrl: `/campaigns/${campaignId}/characters/${leader.id}#faction`,
      })
    }

    // relatedIds of a handover: the faction, then whoever lost it.
    const handovers = changes.filter((c) => c.entityType === 'NPC' && c.field === 'factionRole' && c.newValue === 'LEADER')
    const lost = await prisma.character.findMany({
      where: { campaignId, isAlive: true, id: { in: handovers.flatMap((c) => c.relatedIds?.slice(1) ?? []) } }, select: { id: true, userId: true },
    })
    for (const former of lost) {
      const handover = handovers.find((c) => c.relatedIds?.includes(former.id))!
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: former.userId, campaignId, priority: 'HIGH',
        title: 'You have been thrown out', message: `${handover.reason}. You no longer do.`,
        actionUrl: `/campaigns/${campaignId}/characters/${former.id}`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell faction leaders (non-critical):', error)
  }
}
