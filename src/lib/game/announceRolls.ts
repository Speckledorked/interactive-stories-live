// Tell the table the dice are in, once they are written down.
// The payload names the scene only; each client reads the persisted rolls.

import { campaignChannel } from '@/lib/realtime/channels'
import PusherServer from '@/lib/realtime/pusher-server'

export async function announcePersistedRolls(campaignId: string, sceneId: string): Promise<void> {
  try {
    await PusherServer()?.trigger(campaignChannel(campaignId), 'scene:rolled', { sceneId, campaignId })
  } catch (error) {
    console.error('Failed to broadcast scene:rolled:', error)
  }
}

export async function announceWorldTurned(campaignId: string): Promise<void> {
  try {
    await PusherServer()?.trigger(campaignChannel(campaignId), 'world:turned', { campaignId })
  } catch (error) {
    console.error('Failed to broadcast world:turned:', error)
  }
}
