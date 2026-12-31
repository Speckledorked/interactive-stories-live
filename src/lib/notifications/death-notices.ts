// Telling a player that word of a death has reached their character.
// Best effort, after the turn.

import { prisma } from '@/lib/prisma'
import { howTheyDied, unmetNames } from '@/lib/game/deathNews'
import { NotificationService } from './notification-service'

export async function tellOfDeaths(campaignId: string, turnNumber: number): Promise<void> {
  try {
    const heard = await prisma.eventWitness.findMany({
      where: {
        campaignId, turnNumber, grade: 'TOLD', character: { isAlive: true },
        worldEvent: { type: 'npc.isAlive', newValue: 'deceased' },
      },
      select: {
        distorted: true, character: { select: { id: true, name: true, userId: true } },
        worldEvent: { select: { targetId: true, targetName: true, reason: true } },
      },
      orderBy: { id: 'asc' }, take: 50,
    })
    if (heard.length === 0) return
    const [met, unmet] = await Promise.all([
      prisma.nPC.findMany({
        where: { campaignId, isDiscovered: true, isAlive: false, id: { in: heard.map((h) => h.worldEvent.targetId) } }, select: { id: true },
      }),
      unmetNames(campaignId),
    ])
    for (const { character, worldEvent, distorted } of heard) {
      if (!character || !met.some((n) => n.id === worldEvent.targetId)) continue
      // What travels badly is how it happened, not that it did.
      const how = distorted ? '' : howTheyDied(worldEvent.reason, unmet)
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: character.userId, campaignId, priority: 'HIGH', title: `${worldEvent.targetName} is dead`,
        message: `Word has reached ${character.name}. ${how || 'Nobody seems sure how it happened.'}`,
        actionUrl: `/campaigns/${campaignId}/characters/${character.id}`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player of a death (non-critical):', error)
  }
}
