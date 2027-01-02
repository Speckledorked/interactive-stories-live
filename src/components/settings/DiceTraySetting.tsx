'use client'

import { useEffect, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Switch } from '@/components/ui/switch'

export function DiceTraySetting() {
  const [on, setOn] = useState(false)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    authenticatedFetch('/api/user')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { setOn(!!data?.user?.showDiceTray); setReady(true) })
      .catch(() => setReady(true))
  }, [])

  const change = async (next: boolean) => {
    setOn(next)
    try {
      const response = await authenticatedFetch('/api/user', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ showDiceTray: next }),
      })
      if (!response.ok) setOn(!next)
    } catch {
      setOn(!next)
    }
  }

  if (!ready) return null
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-semibold text-myth-ink">Show the dice</p>
        <p className="mt-1 text-sm text-myth-ink-muted">
          When a risky action is decided, show the two dice and how it went. Off unless you ask. What helped or hindered stays in Behind the screen.
        </p>
      </div>
      <Switch checked={on} onCheckedChange={change} label="Show the dice" />
    </div>
  )
}
