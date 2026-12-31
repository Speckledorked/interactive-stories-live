// Where an admin says what the story's own world is called, when it was not
// worked out or came out wrong.

'use client'

import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import type { WorldMapView } from '@/lib/game/worldMap/view'

export function NameWorld({ url, name, onNamed }: { url: string; name: string | null; onNamed: (map: WorldMapView) => void }) {
  const [typed, setTyped] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (typed === null) return <Button variant="ghost" onClick={() => setTyped(name ?? '')}>{name ? 'Rename' : 'Name this world'}</Button>

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const response = await authenticatedFetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ worldName: typed }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      onNamed(data.map)
      setTyped(null)
    } catch (e) {
      setError((e instanceof Error && e.message) || 'It could not be saved just now.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2">
      <input
        autoFocus aria-label="What this world is called" value={typed} maxLength={60} onChange={(e) => setTyped(e.target.value)}
        className="min-h-[44px] w-52 rounded-lg border border-myth-border bg-myth-surface-sunken px-3 text-sm text-myth-ink"
      />
      <Button type="submit" variant="secondary" disabled={busy || !typed.trim()}>Save</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => { setTyped(null); setError(null) }}>Cancel</Button>
      {error && <p role="alert" className="w-full text-sm text-myth-danger">{error}</p>}
    </form>
  )
}
