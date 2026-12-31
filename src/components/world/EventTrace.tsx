'use client'

// What led to one event, and what came of it.

import { useEffect, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'

interface Step {
  id: string
  turnNumber: number
  text: string
  involving: string[]
}

interface Trace {
  involving: string[]
  causes: Step[]
  effects: Step[]
}

function Steps({ title, steps }: { title: string; steps: Step[] }) {
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold text-myth-ink-faint">{title}</h3>
      <ol className="space-y-1.5">
        {steps.map((step) => (
          <li key={step.id} className="flex items-baseline gap-3 text-sm leading-relaxed text-myth-ink-muted">
            <span className="w-14 flex-shrink-0 text-xs text-myth-ink-faint">Turn {step.turnNumber}</span>
            <span>
              {step.text}
              {step.involving.length > 0 && (
                <span className="text-myth-ink-faint"> ({step.involving.join(', ')})</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function EventTrace({ campaignId, eventId, className = 'sm:ml-[4.75rem]' }: { campaignId: string; eventId: string; className?: string }) {
  const [trace, setTrace] = useState<Trace | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let current = true
    authenticatedFetch(`/api/campaigns/${campaignId}/world-chronicle/${eventId}`)
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (current) setTrace(data)
      })
      .catch(() => current && setFailed(true))
    return () => {
      current = false
    }
  }, [campaignId, eventId])

  return (
    <div className={`mb-3 ml-3 mt-2 space-y-4 border-l border-myth-border pl-4 ${className}`} aria-live="polite">
      {failed ? (
        <p className="text-sm text-myth-danger">This could not be traced. Close it and try again.</p>
      ) : !trace ? (
        <p className="text-sm text-myth-ink-faint">Tracing it back…</p>
      ) : (
        <>
          {trace.involving.length > 0 && (
            <p className="text-sm text-myth-ink-muted">Also involved: {trace.involving.join(', ')}.</p>
          )}
          {trace.causes.length > 0 ? (
            <Steps title="What led to this" steps={trace.causes} />
          ) : (
            // The same words whether nothing did or something hidden did.
            <p className="text-sm text-myth-ink-faint">Nothing more is known about what led to this.</p>
          )}
          {trace.effects.length > 0 && <Steps title="What came of it" steps={trace.effects} />}
        </>
      )}
    </div>
  )
}
