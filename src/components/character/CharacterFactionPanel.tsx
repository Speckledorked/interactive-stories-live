// How things stand with each faction the character leads, to be read. Orders
// are given in a scene (lib/game/factionAccount.ts).
//
// Fetches for itself, like the panels beside it: anybody may open the sheet,
// and this is for the character's player.

'use client'

import { useEffect, useRef, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import type { FactionAccount } from '@/lib/game/factionAccount'

export default function CharacterFactionPanel({ campaignId, characterId }: { campaignId: string; characterId: string }) {
  const [factions, setFactions] = useState<FactionAccount[]>([])
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let gone = false
    authenticatedFetch(`/api/campaigns/${campaignId}/characters/${characterId}/faction`)
      .then(async (response) => { if (response.ok && !gone) setFactions((await response.json()).factions ?? []) })
      // Extra to the sheet, so a failure leaves it out instead of a banner.
      .catch(() => {})
    return () => { gone = true }
  }, [campaignId, characterId])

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
                {part.lines.map((line) => <p key={line}>{line}</p>)}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
