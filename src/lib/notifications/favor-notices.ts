// Telling a player that somebody wants repaying, or has stopped waiting.
// Best effort, after the turn.

import { prisma } from '@/lib/prisma'
import type { WorldChange } from '@/lib/game/tick/types'
import { NotificationService } from './notification-service'

export async function tellOfFavors(campaignId: string, changes: WorldChange[]): Promise<void> {
  try {
    const called = await prisma.debt.findMany({
      where: { campaignId, status: 'OUTSTANDING', direction: 'OWED_BY_CHARACTER', calledTurn: { not: null }, calledToldAt: null },
      include: { character: { select: { id: true, name: true, userId: true } } }, orderBy: { id: 'asc' }, take: 50,
    })
    for (const d of called) {
      const { count } = await prisma.debt.updateMany({ where: { id: d.id, calledToldAt: null }, data: { calledToldAt: new Date() } })
      if (count === 0) continue
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: d.character.userId, campaignId, priority: 'HIGH', title: `${d.counterpartyName} wants a favor repaid`,
        message: `${d.character.name} owes ${d.counterpartyName}, and they are asking you to ${d.asks}. Answer them in a scene. They will not wait forever.`,
        actionUrl: `/campaigns/${campaignId}/characters/${d.character.id}`,
      })
    }

    const given = changes.filter((c) => c.entityType === 'CHARACTER' && c.field === 'favorRefused')
    if (given.length === 0) return
    const owners = await prisma.character.findMany({ where: { id: { in: given.map((c) => c.entityId) } }, select: { id: true, userId: true } })
    for (const change of given) {
      const owner = owners.find((o) => o.id === change.entityId)
      if (owner) await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: owner.userId, campaignId, priority: 'NORMAL', title: `${change.newValue} has stopped waiting`,
        message: `${change.reason}. They will remember it.`, actionUrl: `/campaigns/${campaignId}/characters/${owner.id}`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player about a favor called in (non-critical):', error)
  }
}
