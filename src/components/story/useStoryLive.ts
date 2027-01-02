'use client'

// Hears what happens at the table as it happens, and asks now and then in case
// something was missed.

import { useEffect } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { pusherClient } from '@/lib/pusher'
import { campaignChannel } from '@/lib/realtime/channels'
import type { Story } from './useStory'

export function useStoryLive(story: Story) {
  const {
    campaignId, activeScenes, setError, setSuccess, setActiveMap, setSceneImageUrls, setGeneratingImageFor,
    setSceneTurnInfo, setResolvingMessage, setTurnSaved, loadData, loadRolls,
  } = story

  // Pusher realtime subscriptions
  useEffect(() => {
    // Check if Pusher is configured
    if (!pusherClient) {
      console.warn('Pusher not configured - falling back to polling for updates.')
      return
    }

    // Subscribe to the campaign channel
    const channel = pusherClient.subscribe(campaignChannel(campaignId))

    // Listen for new actions
    channel.bind('action:created', (data: unknown) => {
      console.log('New action created:', data)
      // Refresh data so actions list stays up to date
      loadData()
    })

    // Listen for ask-the-GM clarifications — shared with the whole party,
    // the same "said out loud at the table" visibility a real question has.
    channel.bind('gm:clarification', (data: unknown) => {
      console.log('GM clarification:', data)
      loadData()
    })

    // Turn order updates — null means a player just ended tracking for the
    // scene (hides the widget); otherwise the fresh turn state for
    // whichever scene is active. Also drives whether the "Enable turn
    // order" prompt shows at all, so every connected client agrees on
    // whether tracking is on for this scene without a page reload.
    channel.bind('turn-update', (data: object | null) => {
      setSceneTurnInfo(data)
    })

    channel.bind('scene:rolled', (data: { sceneId?: string }) => {
      if (data.sceneId) loadRolls(data.sceneId)
    })

    // Listen for scene resolution starting
    channel.bind('scene:resolving', (data: { message?: string }) => {
      console.log('Scene resolving:', data)
      setResolvingMessage(data.message || 'MythOS is processing your actions...')
      setError('') // Clear any previous errors
      // Refresh to show RESOLVING status
      loadData()
    })

    // Listen for scene resolutions
    channel.bind('scene:resolved', (data: { sceneId?: string }) => {
      console.log('Scene resolved:', data)
      setResolvingMessage('') // Clear resolving message
      setSuccess('')
      // Refresh data so scene resolution appears
      loadData()
      if (data.sceneId) loadRolls(data.sceneId)
    })

    // MythOS cannot answer yet, so the turn waits
    channel.bind('scene:turn-saved', () => {
      setResolvingMessage('')
      setSuccess('')
      setTurnSaved(true)
      loadData()
    })

    // Listen for resolution failures
    channel.bind('scene:resolution-failed', (data: { error?: string; errorType?: string }) => {
      console.error('Scene resolution failed:', data)
      setResolvingMessage('') // Clear resolving message
      const isTimeout = data.error?.includes('timeout') || data.errorType === 'TimeoutError'
      const message = isTimeout
        ? `MythOS took too long to respond. This can happen during high load. The scene is ready to try again.`
        : `Scene resolution encountered an issue: ${data.error}. The scene is ready to try again.`
      setError(message)
      loadData()
    })

    // Listen for a completed scene illustration (#96) — arrives well after
    // scene:resolved since it runs in its own worker invocation; patches
    // the image in directly rather than a full loadData() refetch, since
    // this is the one piece of scene state this page doesn't otherwise
    // reload for.
    channel.bind('scene:image-ready', (data: { sceneId?: string; imageUrl?: string }) => {
      console.log('Scene image ready:', data)
      const { sceneId, imageUrl } = data
      if (sceneId && imageUrl) {
        setSceneImageUrls(prev => ({ ...prev, [sceneId]: imageUrl }))
        setGeneratingImageFor(prev => (prev[sceneId] ? { ...prev, [sceneId]: false } : prev))
      }
    })

    // Listen for scene resets
    channel.bind('scene:reset', (data: unknown) => {
      console.log('Scene reset:', data)
      loadData()
    })

    // Listen for a regenerated scene intro
    channel.bind('scene:regenerated', (data: unknown) => {
      console.log('Scene intro regenerated:', data)
      loadData()
    })

    // Listen for a deleted scene
    channel.bind('scene:deleted', (data: unknown) => {
      console.log('Scene deleted:', data)
      loadData()
    })

    // Listen for clock updates
    channel.bind('clock:updated', (data: unknown) => {
      console.log('Clock updated:', data)
      // Reload to get latest clock state
      loadData()
    })

    channel.bind('clock:ticked', (data: unknown) => {
      console.log('Clock ticked:', data)
      // Reload to update clock progress
      loadData()
    })

    // Listen for map updates (#291: map generation is now an async job —
    // the completion event carries only a mapId, same minimal-payload
    // convention scene:image-ready uses, so the client refetches the full
    // map rather than expecting the broadcast to carry it).
    channel.bind('map:ready', async (data: unknown) => {
      console.log('Map generated:', data)
      try {
        const mapResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/maps/active`)
        if (mapResponse.ok) {
          const mapData = await mapResponse.json()
          setActiveMap(mapData.map)
        }
      } catch (mapErr) {
        console.error('Failed to refresh map after generation:', mapErr)
      }
    })

    // NOTE (#412): the ai-character-moved / ai-element-added /
    // ai-element-removed listeners lived here, each triggering a full
    // loadData(). Nothing ever published them — AIVisualService's
    // token-movement methods were their only producers and had zero
    // callers themselves — so they were three subscriptions to an event
    // stream that did not exist. Removed with the producers.

    // Safety pause (X-Card). The safety service has always published these
    // and nothing has ever listened, so hitting the X-Card stopped the
    // scene on the server while every other player's screen carried on as
    // though nothing had happened — they kept writing into a scene that
    // could no longer accept anything, and found out only when submission
    // failed. Of everything on this channel, this is the event that most
    // needs to land immediately.
    channel.bind('scene:paused', (data: unknown) => {
      console.log('Scene paused for a safety check-in:', data)
      setResolvingMessage('')
      setError('')
      loadData()
    })

    channel.bind('scene:resumed', (data: unknown) => {
      console.log('Scene resumed:', data)
      setError('')
      loadData()
    })

    // Scene ended by the GM — also published and never listened for, so
    // the table sat on a finished scene until someone reloaded.
    channel.bind('scene:ended', (data: unknown) => {
      console.log('Scene ended:', data)
      setResolvingMessage('')
      setSuccess('')
      loadData()
    })

    // Cleanup on unmount
    return () => {
      if (pusherClient) {
        pusherClient.unsubscribe(campaignChannel(campaignId))
      }
    }
  }, [campaignId])


  // Fallback polling when Pusher is not configured or scene is resolving
  useEffect(() => {
    const hasResolvingScene = activeScenes.some(scene => scene.status === 'RESOLVING')
    const hasActiveScene = activeScenes.some(scene => scene.status === 'AWAITING_ACTIONS' || scene.status === 'RESOLVING')
    // Always poll when resolving; poll every 10s as a safety net when Pusher may miss events
    const shouldPoll = hasResolvingScene || !pusherClient || hasActiveScene

    if (!shouldPoll) {
      return
    }

    // Poll every 3 seconds when a scene is resolving, 10 seconds otherwise
    const pollInterval = hasResolvingScene ? 3000 : 10000

    const pollTimer = setInterval(() => {
      // Silently poll for updates
      loadData()
      const resolving = activeScenes.find(scene => scene.status === 'RESOLVING')
      if (resolving) loadRolls(resolving.id)
    }, pollInterval)

    return () => {
      clearInterval(pollTimer)
    }
  }, [campaignId, activeScenes, pusherClient])
}
