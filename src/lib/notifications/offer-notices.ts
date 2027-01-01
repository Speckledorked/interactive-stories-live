// Telling players that somebody has asked for their help. Best effort, after
// the turn.

import { prisma } from '@/lib/prisma'
import type { WorldChange } from '@/lib/game/tick/types'
import { NotificationService } from './notification-service'

export async function tellOfOffers(campaignId: string, changes: WorldChange[]): Promise<void> {
  try {
    const ids = changes.filter((c) => c.entityType === 'QUEST' && c.field === 'offered').map((c) => c.entityId)
    if (ids.length === 0) return
    const [offers, players] = await Promise.all([
      prisma.quest.findMany({ where: { id: { in: ids }, status: 'OFFERED' }, select: { givenBy: true, description: true } }),
      prisma.character.findMany({ where: { campaignId, isAlive: true }, distinct: ['userId'], select: { userId: true } }),
    ])
    for (const offer of offers) for (const { userId } of players) {
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId, campaignId, priority: 'NORMAL', title: `${offer.givenBy} is asking for help`,
        message: `${offer.description} Say yes, say no or ask for more in a scene.`, actionUrl: `/campaigns/${campaignId}/quests`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player somebody wants their help (non-critical):', error)
  }
}
