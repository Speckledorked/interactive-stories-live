// src/lib/game/sceneEnding.ts
// Closing a scene.

import { prisma } from '@/lib/prisma'
import { campaignChannel } from '@/lib/realtime/channels'
import { PusherServer } from '@/lib/realtime/pusher-server'

/**
 * Closes a scene and tells the table. False when somebody has acted and has
 * not been answered yet: then it stays open.
 *
 * A scene paused for a safety check-in closes whatever is waiting. Nobody
 * should have to sit through one more turn of it.
 */
export async function endScene(campaignId: string, sceneId: string): Promise<boolean> {
  await prisma.scene.updateMany({
    where: {
      id: sceneId,
      status: { not: 'RESOLVED' },
      OR: [{ isPaused: true }, { playerActions: { none: { status: 'pending' } } }],
    },
    data: { status: 'RESOLVED' },
  })
  const scene = await prisma.scene.findUniqueOrThrow({
    where: { id: sceneId }, select: { status: true, sceneNumber: true },
  })
  if (scene.status !== 'RESOLVED') return false
  try {
    await PusherServer()?.trigger(campaignChannel(campaignId), 'scene:ended', { sceneId, sceneNumber: scene.sceneNumber })
  } catch (error) {
    console.error('Could not announce the end of a scene (non-critical):', error)
  }
  return true
}
