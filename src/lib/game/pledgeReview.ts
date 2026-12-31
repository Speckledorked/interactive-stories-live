// The world moves while nobody plays, and a promise can be settled by it: the
// place falls, the faction it was for collapses, somebody else gets there
// first. Once a turn, whatever has newly reached each character is weighed
// against what they have promised.
//
// Only news they have heard, and only what is new since the last look, so a
// quiet turn asks nothing. Deaths a promise depends on are certain and need
// no judging: tick/pledgeTick.ts settles those.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { judgePledges, type PledgeVerdict } from '@/lib/ai/pledgeReview'
import { loadPledgeNews } from './pledgeNews'
import { settlePledge } from './pledges'
import { regardMap } from './regard'
import { persistWorldEvents } from './tick/worldEventLog'
import type { WorldChange } from './tick/types'
import type { SimTurn } from './turnClock'

const MAX_PER_TURN = 12
const MAX_REASON = 200
const ENDS_AS = { impossible: 'FAILED', no_longer_matters: 'RELEASED', kept: 'KEPT' } as const

export async function reviewPledges(campaignId: string, turn: SimTurn): Promise<void> {
  try {
    const pledges = await prisma.pledge.findMany({
      where: {
        campaignId,
        status: 'OPEN',
        character: { isAlive: true },
        OR: [{ needsNpcId: null }, { needsNpc: { isAlive: true } }],
      },
      include: { character: { select: { name: true } } },
      orderBy: [{ checkedTurn: 'asc' }, { id: 'asc' }],
    })
    const news = await loadPledgeNews(campaignId, pledges)
    const due = pledges
      .filter((p) => news.get(p.id)?.some((item) => item.heardTurn > p.checkedTurn))
      .slice(0, MAX_PER_TURN)
    if (due.length === 0) return

    const verdicts = await judgePledges(campaignId, due.map((p) => ({
      promise: p.description, madeBy: p.character.name, madeTo: p.toName, news: news.get(p.id)!.map((n) => n.text),
    })))
    if (!verdicts) return

    for (const verdict of verdicts) {
      const pledge = due[verdict.promise - 1]
      const items = news.get(pledge.id)!
      const settling = items[(verdict.news ?? items.length) - 1] ?? items[items.length - 1]
      const changes = verdict.verdict === 'stands' ? [] : await settle(pledge.id, verdict, verdict.verdict, settling, campaignId)
      if (changes.length > 0) await persistWorldEvents(campaignId, turn, changes)
    }
    await prisma.pledge.updateMany({ where: { id: { in: due.map((p) => p.id) } }, data: { checkedTurn: turn } })
  } catch (error) {
    console.error('  ⚠️ Could not weigh news against promises:', error)
  }
}

async function settle(
  pledgeId: string,
  verdict: PledgeVerdict,
  ending: keyof typeof ENDS_AS,
  news: { eventId: string; text: string },
  campaignId: string
): Promise<WorldChange[]> {
  return prisma.$transaction(async (tx) => {
    // A scene may have settled it while this was being weighed.
    const pledge = await tx.pledge.findFirst({
      where: { id: pledgeId, status: 'OPEN' },
      include: { character: { select: { id: true, name: true, relationships: true, locationId: true } } },
    })
    if (!pledge) return []
    const { character } = pledge
    const relationships = { ...regardMap(character.relationships) }
    const meta = await tx.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } })
    const changes = await settlePledge(
      tx,
      { campaignId, characterId: character.id, characterName: character.name, locationId: character.locationId, relationships },
      pledge,
      ENDS_AS[ending],
      verdict.because?.trim().slice(0, MAX_REASON) || news.text,
      meta?.currentTurnNumber ?? 0,
      false,
      // Late before it became impossible is their own doing.
      { atFault: ending === 'impossible' && pledge.overdueSince !== null, toUnaware: ending === 'impossible', endedByEventId: news.eventId }
    )
    await tx.character.update({ where: { id: character.id }, data: { relationships: relationships as unknown as Prisma.InputJsonObject } })
    console.log(`  🤝 News settled ${character.name}'s promise as ${ENDS_AS[ending]}: ${pledge.description}`)
    return changes.map((change) => ({
      ...change,
      causes: [
        { type: 'character.promiseMade', target: [character.id], newValue: [String(change.previousValue)] },
        { eventId: news.eventId },
      ],
    }))
  })
}
