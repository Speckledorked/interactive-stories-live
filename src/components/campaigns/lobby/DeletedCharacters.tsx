'use client'

import { useEffect, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'

interface Gone { id: string; name: string; deletedAt: string; deletedBy: string | null }

/**
 * Under the list of characters, and only while there is somebody to bring
 * back. `roster` is who is there now, so a deletion shows up here at once.
 */
export function DeletedCharacters({ campaignId, roster, onBack }: { campaignId: string; roster: string; onBack: () => Promise<unknown> | void }) {
  const [gone, setGone] = useState<Gone[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let stale = false
    authenticatedFetch(`/api/campaigns/${campaignId}/characters/deleted`)
      .then((r) => (r.ok ? r.json() : { characters: [] }))
      .then((body) => { if (!stale) setGone(body.characters ?? []) })
      .catch(() => {})
    return () => { stale = true }
  }, [campaignId, roster])

  const back = async (id: string) => {
    setBusy(id)
    setError('')
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/characters/deleted`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ characterId: id }),
      })
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error)
      setGone((was) => was.filter((g) => g.id !== id))
      await onBack()
    } catch (err) {
      setError((err instanceof Error && err.message) || 'Could not bring them back. Try again.')
    } finally {
      setBusy(null)
    }
  }

  if (gone.length === 0) return null
  return (
    <div className="mt-3 space-y-1 px-5">
      {gone.map((g) => (
        <p key={g.id} className="flex flex-wrap items-center gap-x-2 text-sm text-myth-ink-faint">
          <span>
            {g.name} was deleted{g.deletedBy ? ` by ${g.deletedBy}` : ''} on{' '}
            {new Date(g.deletedAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.
          </span>
          <Button variant="ghost" size="sm" type="button" disabled={busy !== null} onClick={() => back(g.id)}>
            {busy === g.id ? 'Bringing them back…' : 'Bring back'}
          </Button>
        </p>
      ))}
      {error && <p role="alert" className="text-sm text-myth-danger">{error}</p>}
    </div>
  )
}
