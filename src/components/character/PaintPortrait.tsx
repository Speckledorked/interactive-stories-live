'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { authenticatedFetch } from '@/lib/clientAuth'
import type { PortraitKind, PortraitState, PortraitStatus } from '@/lib/game/portraitTypes'

const POLL_MS = 4000

const WENT_WRONG: Partial<Record<PortraitStatus, string>> = {
  FAILED: 'The portrait did not come through. Try again.',
  BLOCKED: 'This portrait was refused because of something in the description. Change how they are described, then try again.',
}

// Asks for a portrait and waits for it. Also picks up one already being
// painted when the page opens, such as a character's first.
export function PaintPortrait({
  campaignId,
  kind,
  id,
  initial,
  canPaint,
  onPainted,
}: {
  campaignId: string
  kind: PortraitKind
  id: string
  initial: PortraitState
  canPaint: boolean
  onPainted: (url: string) => void
}) {
  const [status, setStatus] = useState(initial.status)
  const [error, setError] = useState('')
  const onPaintedRef = useRef(onPainted)
  onPaintedRef.current = onPainted

  useEffect(() => {
    if (status !== 'PENDING') return
    let stopped = false
    const timer = setInterval(async () => {
      try {
        const res = await authenticatedFetch(`/api/campaigns/${campaignId}/portraits?kind=${kind}&id=${id}`)
        if (!res.ok || stopped) return
        const next: PortraitState = await res.json()
        // The server turns a lost request into FAILED, so this always ends.
        if (stopped || next.status === 'PENDING') return
        setStatus(next.status)
        if (next.status === 'READY' && next.url) onPaintedRef.current(next.url)
      } catch {
        // Offline for a moment: the next tick asks again.
      }
    }, POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [status, campaignId, kind, id])

  if (status === 'PENDING') {
    return <p className="text-xs italic text-myth-ink-faint" role="status">Painting the portrait…</p>
  }
  if (!canPaint) return null

  const problem = error || WENT_WRONG[status]

  const paint = async () => {
    setError('')
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/portraits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, id }),
      })
      if (res.ok) setStatus('PENDING')
      else setError((await res.json().catch(() => null))?.error || 'The portrait could not be started.')
    } catch {
      setError('The portrait could not be started.')
    }
  }

  return (
    <div>
      <Button type="button" variant="ghost" size="sm" onClick={paint}>
        {initial.url || status === 'READY' ? 'Repaint portrait' : 'Paint a portrait'}
      </Button>
      {problem && <p className="mt-1 text-xs text-myth-danger" role="alert">{problem}</p>}
    </div>
  )
}
