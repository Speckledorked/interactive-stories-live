// How each war in progress began, for the storyteller: the same chain a
// player can trace in the chronicle, so the two never disagree.

import { prisma } from '@/lib/prisma'
import { buildWorldEventFog } from '@/lib/api/worldEventFog'
import { getTraceEvent, stepText, tellEvents, traceEvents } from './eventTrace'

/** Wars traced for one scene, and steps told of each. */
const MAX_WARS = 3
const MAX_STEPS = 4

export async function loadWarOrigins(
  campaignId: string,
  wars: Array<{ id: string; attackerFactionId: string; defenderFactionId: string; startedTurn: number }>
): Promise<Map<string, string>> {
  const origins = new Map<string, string>()
  if (wars.length === 0) return origins
  try {
    const isVisible = await buildWorldEventFog(campaignId, 'PLAYER')
    await Promise.all(wars.slice(0, MAX_WARS).map(async (war) => {
      const declared = await prisma.worldEvent.findFirst({
        where: {
          campaignId, type: 'faction.warDeclared', targetId: war.attackerFactionId,
          turnNumber: war.startedTurn, relatedIds: { has: war.defenderFactionId },
        },
        select: { id: true },
      })
      const event = declared && (await getTraceEvent(campaignId, declared.id))
      if (!event) return
      const steps = await tellEvents(campaignId, 'PLAYER', await traceEvents(event, 'causes', isVisible))
      if (steps.length > 0) origins.set(war.id, steps.slice(-MAX_STEPS).map(stepText).join(' '))
    }))
  } catch (error) {
    // A war without its history still reads; a scene that failed over it does not.
    console.error('War origins lookup failed (non-critical):', error)
  }
  return origins
}
