// src/components/admin/GiveCredit.tsx
// One player's balance, and a way to add to it for free.

'use client'

import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'

interface GiveCreditProps {
  userId: string
  who: string
  balanceCents: number
  playsFree: boolean
}

export function GiveCredit({ userId, who, balanceCents, playsFree }: GiveCreditProps) {
  const [balance, setBalance] = useState(balanceCents)
  const [dollars, setDollars] = useState('')
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState('')

  if (playsFree) return <span className="text-xs text-myth-ink-muted">Plays free</span>

  const give = async (e: React.FormEvent) => {
    e.preventDefault()
    setSending(true)
    setNote('')
    try {
      const response = await authenticatedFetch('/api/admin/credit', {
        method: 'POST',
        body: JSON.stringify({ userId, dollars: Number(dollars) }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      setBalance(data.balanceCents)
      setNote(`Gave $${Number(dollars).toFixed(2)}`)
      setDollars('')
    } catch (err) {
      setNote((err instanceof Error && err.message) || 'Could not add the credit')
    } finally {
      setSending(false)
    }
  }

  return (
    <form onSubmit={give} className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-myth-ink">${(balance / 100).toFixed(2)}</span>
      <input
        type="number"
        min="0.01"
        max="100"
        step="0.01"
        required
        value={dollars}
        onChange={(e) => setDollars(e.target.value)}
        placeholder="$"
        aria-label={`Dollars to give ${who}`}
        className="w-16 rounded border border-myth-border bg-myth-surface-sunken px-2 py-1 text-myth-ink"
      />
      <Button type="submit" variant="secondary" size="sm" disabled={sending || !dollars}>
        {sending ? 'Giving…' : 'Give'}
      </Button>
      {note && <span role="status" className="text-myth-ink-muted">{note}</span>}
    </form>
  )
}
