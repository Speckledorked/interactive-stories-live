// Telling a player that somebody is holding a secret over their character,
// and what came of holding one over somebody else. Best effort, after the turn.
//
// What the secret is stays out of it: a notification can light up a phone.

import { prisma } from '@/lib/prisma'
import { HELD, holderOf, targetOf } from '@/lib/game/leverage'
import { wantWords } from '@/lib/game/leverageTerms'
import { NotificationService } from './notification-service'

export async function tellOfLeverage(campaignId: string): Promise<void> {
  try {
    const waiting = await prisma.leverage.findMany({
      where: {
        campaignId, toldAt: null,
        OR: [{ targetCharacterId: { not: null }, status: 'PRESSED' }, { holderCharacterId: { not: null }, status: { in: ['GAVE_IN', 'DEFIED'] } }],
      },
      include: HELD, orderBy: { id: 'asc' }, take: 50,
    })
    for (const l of waiting) {
      // Two world turns can land together. One of them does the telling.
      const { count } = await prisma.leverage.updateMany({ where: { id: l.id, toldAt: null }, data: { toldAt: new Date() } })
      if (count === 0) continue
      const [holder, target] = [holderOf(l).name, targetOf(l).name]
      const asking = l.status === 'PRESSED'
      const player = (asking ? l.targetCharacter : l.holderCharacter)!
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: player.userId, campaignId, priority: 'HIGH',
        title: asking ? `${holder} knows your secret` : l.status === 'GAVE_IN' ? `${target} has given in` : `${target} will not give in`,
        message: asking
          ? `They want ${wantWords(l)} to keep quiet. Give ${player.name}'s answer in a scene. Silence will be taken as a no.`
          : l.status === 'GAVE_IN' ? `You asked for ${wantWords(l)}. They will not forget it.` : 'They dare you to tell. What you do about it is up to you.',
        actionUrl: `/campaigns/${campaignId}/characters/${player.id}#secrets`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a player about a secret held over somebody (non-critical):', error)
  }
}
