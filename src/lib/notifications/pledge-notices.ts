// Telling a player that somebody has gone back on a promise to them.
// Best effort, after the turn.

import { prisma } from '@/lib/prisma'
import { NotificationService } from './notification-service'

export async function tellOfBrokenWords(campaignId: string): Promise<void> {
  try {
    const broken = await prisma.npcPledge.findMany({
      where: { campaignId, status: 'BROKEN', toldAt: null }, orderBy: { id: 'asc' }, take: 50,
      include: { npc: { select: { name: true } }, character: { select: { id: true, name: true, userId: true } } },
    })
    for (const p of broken) {
      const { count } = await prisma.npcPledge.updateMany({ where: { id: p.id, toldAt: null }, data: { toldAt: new Date() } })
      if (count === 0) continue
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: p.character.userId, campaignId, priority: 'NORMAL', title: `${p.npc.name} did not keep their word`,
        message: `The time has come and gone, and ${p.npc.name} has not done what they promised ${p.character.name}: ${p.description}.${p.weight >= 2 ? ' They owe you for it.' : ''}`,
        actionUrl: `/campaigns/${campaignId}/characters/${p.character.id}`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player about a broken promise (non-critical):', error)
  }
}
