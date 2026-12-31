// The promises a character has made: what still stands, then what became of
// the rest. Shared by the sheet and the snapshot so they cannot disagree.
// News and endings open into how they came about; scenes link to the log.

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'
import { EventTrace } from '@/components/world/EventTrace'
import type { PledgeForSheet } from '@/lib/game/pledges'

const ENDED: Record<NonNullable<PledgeForSheet['settled']>, { text: string; tone: string }> = {
  kept: { text: 'Kept', tone: 'text-myth-good' },
  broken: { text: 'Broken', tone: 'text-myth-danger' },
  failed: { text: 'Could not be kept', tone: 'text-myth-warn' },
  released: { text: 'Let go', tone: 'text-myth-ink-faint' },
}

function Ending({ pledge: p }: { pledge: PledgeForSheet }) {
  return (
    <>
      <span className={ENDED[p.settled!].tone}>{ENDED[p.settled!].text}</span>
      {p.from ? ` · by ${p.from}` : p.to ? ` · ${p.to}` : ''}
      {p.outcome ? ` · ${p.outcome}` : ''}
    </>
  )
}

function Traceable({ campaignId, eventId, children }: { campaignId: string; eventId: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-[44px] w-full items-center gap-2 rounded text-left hover:text-myth-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-myth-border"
      >
        <span className="min-w-0 flex-1 break-words">{children}</span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-myth-ink-faint transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <EventTrace campaignId={campaignId} eventId={eventId} className="" />}
    </>
  )
}

function SceneLink({ campaignId, sceneId, children }: { campaignId: string; sceneId: string; children: React.ReactNode }) {
  return (
    <Link href={`/campaigns/${campaignId}/story-log?scene=${sceneId}`} className="inline-flex min-h-[44px] items-center text-xs text-myth-accent hover:underline">
      {children}
    </Link>
  )
}

export default function PledgeList({ campaignId, pledges }: { campaignId: string; pledges: PledgeForSheet[] }) {
  const open = pledges.filter((p) => !p.settled)
  const settled = pledges.filter((p) => p.settled)

  return (
    <div className="space-y-3">
      {open.length > 0 && (
        <ul className="space-y-2">
          {open.map((p) => (
            <li
              key={p.id}
              className={`rounded-lg border p-3 ${p.overdue ? 'border-myth-danger/30 bg-myth-danger/10' : 'border-myth-border bg-myth-surface-sunken'}`}
            >
              <p className="break-words text-sm text-myth-ink">{p.text}</p>
              {(p.from || p.to || p.sworn || p.due) && (
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-myth-ink-muted">
                  {(p.from || p.to || p.sworn) && <span>{p.sworn ? 'Sworn' : 'Promised'}{p.from ? ` to you by ${p.from}` : p.to ? ` to ${p.to}` : ''}</span>}
                  {p.due && <span className={p.overdue ? 'text-myth-danger' : ''}>{p.overdue ? 'Was due' : 'Due'} {p.due}</span>}
                </p>
              )}
              {p.news.length > 0 && (
                <div className="mt-2 border-t border-myth-border pt-2 text-xs text-myth-ink-muted">
                  <p className="font-medium text-myth-ink">Since then, you have heard</p>
                  <ul className="mt-1 space-y-0.5">
                    {p.news.map((item) => (
                      <li key={item.eventId}>
                        <Traceable campaignId={campaignId} eventId={item.eventId}>{item.text}</Traceable>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {p.madeInScene && <SceneLink campaignId={campaignId} sceneId={p.madeInScene}>{p.from ? 'Read where they made it' : 'Read where you made it'}</SceneLink>}
            </li>
          ))}
        </ul>
      )}
      {settled.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-xs text-myth-ink-muted">How the others ended ({settled.length})</summary>
          <ul className="mt-2 space-y-2">
            {settled.map((p) => (
              <li key={p.id} className="rounded-lg border border-myth-border bg-myth-surface-sunken p-3">
                <p className="break-words text-sm text-myth-ink-muted">{p.text}</p>
                <div className="mt-1 text-xs text-myth-ink-muted">
                  {p.endingEvent ? (
                    <Traceable campaignId={campaignId} eventId={p.endingEvent}><Ending pledge={p} /></Traceable>
                  ) : (
                    <Ending pledge={p} />
                  )}
                </div>
                {(p.madeInScene || p.endedInScene) && (
                  <div className="flex flex-wrap gap-x-4">
                    {p.madeInScene && <SceneLink campaignId={campaignId} sceneId={p.madeInScene}>Where it was made</SceneLink>}
                    {p.endedInScene && p.endedInScene !== p.madeInScene && (
                      <SceneLink campaignId={campaignId} sceneId={p.endedInScene}>Where it ended</SceneLink>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
