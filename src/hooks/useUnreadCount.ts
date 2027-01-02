// src/hooks/useUnreadCount.ts
//
// How many notifications are waiting, for the bell. It lives in the chrome
// rather than the panel, because a badge matters most while the panel is
// closed. Best effort: no Pusher, no session or a failed request leave it at
// 0 and show no badge.

'use client'

import { useCallback, useEffect, useState } from 'react'
import { openChannel } from '@/lib/realtime/pusher-client'
import { authenticatedFetch, isAuthenticated, getUser } from '@/lib/clientAuth'
import { userChannel } from '@/lib/realtime/channels'
import { useRealtimeReconnect } from './useRealtimeReconnect'

export function useUnreadCount(): [number, (count: number) => void] {
  const [count, setCount] = useState(0)

  const refetch = useCallback(() => {
    if (!isAuthenticated()) return
    authenticatedFetch('/api/notifications?view=unread&limit=1')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (typeof data?.unread === 'number') setCount(data.unread)
      })
      .catch(() => {
        // No badge is a fine outcome; never surface this to the user.
      })
  }, [])

  // #502: events published while disconnected are gone for good, so a
  // dropped connection would freeze the count. Re-read it on reconnect.
  useRealtimeReconnect(refetch)

  useEffect(() => {
    const user = getUser()
    if (!user?.id) return
    refetch()

    const channel = openChannel(userChannel(user.id))
    if (!channel) return

    const onCount = (counts: { unread?: number }) => {
      if (typeof counts?.unread === 'number') setCount(counts.unread)
    }
    const onReceived = (notification: { status?: string }) => {
      if (notification?.status === 'UNREAD') setCount((c) => c + 1)
    }
    channel.bind('notification-count-update', onCount)
    channel.bind('notification-received', onReceived)
    return () => channel.close()
  }, [refetch])

  return [count, setCount]
}
