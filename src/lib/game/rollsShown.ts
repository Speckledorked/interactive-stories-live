// The latest persisted rolls of a scene, as this viewer may see them.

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
    select: { campaignId: true },
  })
  if (!scene || scene.campaignId !== campaignId) return null

  const actions = await prisma.playerAction.findMany({
    where: { sceneId, rollMade: { not: null } },
    select: { rollMade: true, exchangeNumber: true },
  })
  const latest = actions.reduce((most, a) => Math.max(most, a.exchangeNumber ?? 0), -1)
  const rollIds = actions.filter((a) => (a.exchangeNumber ?? 0) === latest).map((a) => a.rollMade!)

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

  const exchange = latest < 0 ? null : latest
  const death = saves.filter((row) => {
    const receipt = row.receipt as { exchange?: number } | null
    return exchange === null || receipt?.exchange === exchange
  })

  const admin = isCampaignAdmin(viewer.role)
  return [...moves, ...death]
    .filter((row) => !row.isSecret || admin || row.userId === viewer.userId)
    .flatMap((row) => {
      const shown = showPersistedRoll({ ...row, characterName: row.character.name })
      return shown ? [shown] : []
    })
}
