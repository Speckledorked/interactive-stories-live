// Telling a player that a law has reached them: they have been called up, or
// a neighbor's borders have changed what the faction they lead lives on.
// Best effort, after the turn.

import { prisma } from '@/lib/prisma'
import type { WorldChange } from '@/lib/game/tick/types'
import { NotificationService } from './notification-service'

export async function tellOfLaws(campaignId: string, changes: WorldChange[]): Promise<void> {
  try {
    const called = await prisma.debt.findMany({
      where: { campaignId, status: 'OUTSTANDING', lawId: { not: null }, toldAt: null },
      include: { character: { select: { id: true, name: true, userId: true } } }, orderBy: { id: 'asc' }, take: 50,
    })
    for (const levy of called) {
      // Two world turns can land together. One of them does the telling.
      const { count } = await prisma.debt.updateMany({ where: { id: levy.id, toldAt: null }, data: { toldAt: new Date() } })
      if (count === 0) continue
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: levy.character.userId, campaignId, priority: 'HIGH',
        title: `${levy.character.name} has been called up`,
        message: `${levy.counterpartyName} has called everybody able to arms, and its recruiters have ${levy.character.name}'s name. Serve, talk your way out or run: play it in a scene.`,
        actionUrl: `/campaigns/${campaignId}/characters/${levy.characterId}`,
      })
    }

    const trade = changes.filter((c) => c.entityType === 'FACTION' && c.field === 'borderTrade')
    if (trade.length === 0) return
    const led = await prisma.faction.findMany({
      where: { campaignId, id: { in: trade.map((c) => c.entityId) }, leaderCharacterId: { not: null } },
      select: { id: true, leaderCharacter: { select: { id: true, userId: true } } },
    })
    for (const f of led) {
      for (const change of trade.filter((c) => c.entityId === f.id)) {
        await NotificationService.createNotification({
          type: 'WORLD_EVENT', userId: f.leaderCharacter!.userId, campaignId, priority: 'NORMAL',
          title: change.newValue === 'FLOWING' ? 'Trade is picking up' : 'Trade has stopped', message: `${change.reason}.`,
          actionUrl: `/campaigns/${campaignId}/characters/${f.leaderCharacter!.id}#faction`,
        })
      }
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player what a law did to them (non-critical):', error)
  }
}
