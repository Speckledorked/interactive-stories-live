// How things stand with each faction the character leads, to be read, and a
// letter to write to it. Orders are otherwise given in a scene
// (lib/game/factionAccount.ts).
//
// Fetches for itself, like the panels beside it: anybody may open the sheet,
// and this is for the character's player.

'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { authenticatedFetch } from '@/lib/clientAuth'
import type { FactionAccount } from '@/lib/game/factionAccount'

function Letter({ url, faction, onSent }: { url: string; faction: FactionAccount; onSent: (factions: FactionAccount[]) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await authenticatedFetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ factionId: faction.id, text }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error)
      setText('')
      onSent(body.factions)
    } catch (e) {
      setError((e instanceof Error && e.message) || 'Could not send your letter')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="mt-6 max-w-prose space-y-3" onSubmit={(e) => { e.preventDefault(); void send() }}>
      <p className="text-sm leading-relaxed text-myth-ink-muted">
        What you order in a scene is done at once. From anywhere else, write to them. A letter takes as long as the road does, and whoever opens it will do what they can and write back.
      </p>
      <Textarea label={`Write to ${faction.name}`} value={text} maxLength={1200} rows={4} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" size="sm" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send it'}</Button>
      {error && <p role="alert" className="text-sm text-myth-danger">{error}</p>}
    </form>
  )
}

export default function CharacterFactionPanel({ campaignId, characterId }: { campaignId: string; characterId: string }) {
  const [factions, setFactions] = useState<FactionAccount[]>([])
  const [yours, setYours] = useState(false)
  const top = useRef<HTMLDivElement>(null)

  const url = `/api/campaigns/${campaignId}/characters/${characterId}/faction`
  useEffect(() => {
    let gone = false
    authenticatedFetch(url)
      .then(async (response) => {
        if (!response.ok) return
        const body = await response.json()
        if (gone) return
        setFactions(body.factions ?? [])
        setYours(body.yours === true)
      })
      // Extra to the sheet, so a failure leaves it out instead of a banner.
      .catch(() => {})
    return () => { gone = true }
  }, [url])

  // The notification that brings a player here points at a section that was
  // not on the page yet when the browser looked for it.
  const loaded = factions.length > 0
  useEffect(() => {
    if (loaded && window.location.hash === '#faction') top.current?.scrollIntoView()
  }, [loaded])

  if (!loaded) return null
  return (
    <div id="faction" ref={top} className="scroll-mt-32">
      {factions.map((f) => (
        <section key={f.id} className="mt-6 rounded-lg border border-myth-border bg-myth-surface p-5 sm:p-6">
          <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-myth-ink-faint">You lead</h2>
          <p className="mb-4 break-words font-display text-xl text-myth-ink">{f.name}</p>
          <div className="max-w-prose space-y-5">
            {f.parts.map((part, i) => (
              <div key={part.heading ?? i} className="space-y-2 break-words text-sm leading-relaxed text-myth-ink-muted">
                {part.heading && <h3 className="font-display text-base text-myth-ink">{part.heading}</h3>}
                {part.lines.map((line, n) => <p key={n} className="whitespace-pre-line">{line}</p>)}
              </div>
            ))}
          </div>
          {yours && <Letter url={url} faction={f} onSent={setFactions} />}
        </section>
      ))}
    </div>
  )
}
