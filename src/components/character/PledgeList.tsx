// The promises a character has made: what still stands, then what became of
// the rest. Shared by the sheet and the snapshot so they cannot disagree.

import type { PledgeForSheet } from '@/lib/game/pledges'

const ENDED: Record<NonNullable<PledgeForSheet['settled']>, { text: string; tone: string }> = {
  kept: { text: 'Kept', tone: 'text-myth-good' },
  broken: { text: 'Broken', tone: 'text-myth-danger' },
  failed: { text: 'Could not be kept', tone: 'text-myth-warn' },
  released: { text: 'Let go', tone: 'text-myth-ink-faint' },
}

export default function PledgeList({ pledges }: { pledges: PledgeForSheet[] }) {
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
              {(p.to || p.sworn || p.due) && (
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-myth-ink-muted">
                  {(p.to || p.sworn) && <span>{p.sworn ? 'Sworn' : 'Promised'}{p.to ? ` to ${p.to}` : ''}</span>}
                  {p.due && <span className={p.overdue ? 'text-myth-danger' : ''}>{p.overdue ? 'Was due' : 'Due'} {p.due}</span>}
                </p>
              )}
              {p.news.length > 0 && (
                <div className="mt-2 border-t border-myth-border pt-2 text-xs text-myth-ink-muted">
                  <p className="font-medium text-myth-ink">Since then, you have heard</p>
                  <ul className="mt-1 space-y-0.5">
                    {p.news.map((line) => <li key={line} className="break-words">{line}</li>)}
                  </ul>
                </div>
              )}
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
                <p className="mt-1 text-xs text-myth-ink-muted">
                  <span className={ENDED[p.settled!].tone}>{ENDED[p.settled!].text}</span>
                  {p.to ? ` · ${p.to}` : ''}
                  {p.outcome ? ` · ${p.outcome}` : ''}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
