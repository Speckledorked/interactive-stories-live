// The persisted rolls of the turn on screen, as this viewer may see them.

import { prisma } from '@/lib/prisma'
import { isCampaignAdmin, type CampaignRole } from '@/lib/api/visibility'
import { showPersistedRoll, type ShownRoll } from './rollShow'

export async function rollsShownFor(
  campaignId: string,
  sceneId: string,
  viewer: { userId: string; role: CampaignRole },
): Promise<ShownRoll[] | null> {
  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    select: { campaignId: true, status: true, currentExchange: true },
  })
  if (!scene || scene.campaignId !== campaignId) return null

  const actions = await prisma.playerAction.findMany({
    where: { sceneId },
    select: { rollMade: true, exchangeNumber: true, status: true },
  })
  // The turn being decided, or else the last one told. Often nobody rolled in
  // it, and then there are no dice: never the ones from a turn before.
  const exchange = scene.status === 'RESOLVING'
    ? scene.currentExchange ?? 0
    : actions.reduce((most, a) => (a.status === 'resolved' ? Math.max(most, a.exchangeNumber ?? 0) : most), -1)
  const rollIds = actions.flatMap((a) => (a.rollMade && (a.exchangeNumber ?? 0) === exchange ? [a.rollMade] : []))

  const [moves, saves] = await Promise.all([
    rollIds.length === 0
      ? Promise.resolve([])
      : prisma.diceRoll.findMany({
        where: { id: { in: rollIds }, campaignId, sceneId },
        select: {
          id: true, rollType: true, dice: true, modifier: true, total: true, outcome: true,
          receipt: true, description: true, isSecret: true, userId: true,
          character: { select: { name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    prisma.diceRoll.findMany({
      where: { campaignId, sceneId, rollType: 'death_save' },
      select: {
        id: true, rollType: true, dice: true, modifier: true, total: true, outcome: true,
        receipt: true, description: true, isSecret: true, userId: true,
        character: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ])

  const death = saves.filter((row) => (row.receipt as { exchange?: number } | null)?.exchange === exchange)

  const admin = isCampaignAdmin(viewer.role)
  return [...moves, ...death]
    .filter((row) => !row.isSecret || admin || row.userId === viewer.userId)
    .flatMap((row) => {
      const shown = showPersistedRoll({ ...row, characterName: row.character.name })
      return shown ? [shown] : []
    })
}
