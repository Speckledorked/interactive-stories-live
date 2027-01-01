// How a character spends the days between scenes. Said in the player's own
// words and told back as a diary; the world's clock does the rest.

'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

export interface DowntimeDay { id: string; day: number; text: string; needsAnswer: boolean; response: string | null; outcome: string | null }
export interface DowntimeActivity {
  id: string
  playerDescription: string
  summary: string
  status: string
  day: number
  estimatedDays: number
  costs: { gold?: number; items?: Array<{ name: string; quantity: number }>; favor?: { counterparty_name: string } | null; requiresQuest?: { name: string } | null }
  outcome: string | null
  events: DowntimeDay[]
}

type Send = (text: string) => Promise<string | null>

const days = (n: number) => (n === 1 ? 'a day' : `${n} days`)

/** Pure. Where it has got to, as a sentence. */
export function howFar(a: Pick<DowntimeActivity, 'day' | 'estimatedDays'>): string {
  const left = a.estimatedDays - a.day
  if (a.day === 0) return `You have only just begun. It should take about ${days(a.estimatedDays)}.`
  return left <= 1 ? `You are ${days(a.day)} in, and nearly done.` : `You are ${days(a.day)} in, with about ${days(left)} to go.`
}

/** Pure. What it asked of them, as a sentence, or nothing. */
export function whatItCost({ gold, items, favor, requiresQuest }: DowntimeActivity['costs']): string {
  const paid = [gold ? `${gold} gold` : null, ...(items ?? []).map((i) => (i.quantity > 1 ? `${i.quantity} ${i.name}` : i.name))].filter(Boolean)
  return [
    paid.length > 0 ? `It cost you ${paid.join(', ')}.` : null,
    favor ? `You owe ${favor.counterparty_name} for it.` : null,
    requiresQuest ? `It cannot be finished until "${requiresQuest.name}" is.` : null,
  ].filter(Boolean).join(' ')
}

/** A box to write in and one button to send it. */
function Say({ label, placeholder, action, start = '', send }: { label: string; placeholder: string; action: string; start?: string; send: Send }) {
  const [text, setText] = useState(start)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true)
    const wrong = await send(text.trim())
    setBusy(false)
    setError(wrong)
    if (!wrong) setText('')
  }
  return (
    <div className="mt-3">
      <Textarea aria-label={label} placeholder={placeholder} rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
      {error && <p role="alert" className="mt-2 text-sm text-myth-danger">{error}</p>}
      <div className="mt-2 flex justify-end">
        <Button size="sm" onClick={submit} disabled={busy || !text.trim()}>{busy ? 'One moment…' : action}</Button>
      </div>
    </div>
  )
}

const quiet = 'text-left text-sm italic text-myth-ink-muted underline decoration-dotted underline-offset-4 hover:text-myth-ink'

export function Downtime({ activities, suggestions = [], onSpend, onAnswer }: {
  activities: DowntimeActivity[]
  suggestions?: string[]
  onSpend?: (description: string, instead: boolean) => Promise<string | null>
  onAnswer?: (eventId: string, response: string) => Promise<string | null>
}) {
  const [idea, setIdea] = useState('')
  const [changing, setChanging] = useState(false)
  const now = activities.find((a) => a.status === 'active')
  const done = activities.filter((a) => a.status === 'completed' || a.status === 'failed').slice(0, 3)
  const spend: Send = async (text) => {
    const wrong = (await onSpend?.(text, !!now)) ?? null
    if (!wrong) setChanging(false)
    return wrong
  }

  return (
    <div className="mx-auto max-w-2xl space-y-8 break-words">
      {now && (
        <section>
          <h2 className="font-display text-xl font-semibold text-myth-ink">{now.summary}</h2>
          <p className="mt-2 text-sm text-myth-ink-muted">{howFar(now)} {whatItCost(now.costs)}</p>
          <ol className="mt-4 space-y-4">
            {now.events.map((e) => (
              <li key={e.id} className="border-l border-myth-border pl-4">
                <p className="text-xs uppercase tracking-wide text-myth-ink-faint">Day {e.day}</p>
                <p className="mt-1 text-myth-ink">{e.text}</p>
                {e.response && <p className="mt-2 italic text-myth-ink-muted">{e.response}</p>}
                {e.outcome && <p className="mt-2 text-myth-ink">{e.outcome}</p>}
                {e.needsAnswer && onAnswer && (
                  <Say label="Your answer" placeholder="What do you do?" action="Answer" send={(text) => onAnswer(e.id, text)} />
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {onSpend && (now && !changing ? (
        <button type="button" className={quiet} onClick={() => setChanging(true)}>Give this up and do something else</button>
      ) : (
        <section>
          <h2 className="font-display text-lg font-semibold text-myth-ink">{now ? 'What will you do instead?' : 'How do you spend your days?'}</h2>
          <p className="mt-1 text-sm text-myth-ink-muted">
            {now
              ? 'What you put into this is spent, and it comes to nothing.'
              : 'Between scenes your time is your own. It passes with the world\'s, so a week of work takes a week, and what goes on around you will find its way in.'}
          </p>
          <Say key={idea} start={idea} label="How you spend your days" placeholder="I look for somebody who will teach me to forge a blade…" action="Begin" send={spend} />
          {suggestions.length > 0 && (
            <div className="mt-4 space-y-2">
              <p className="text-xs uppercase tracking-wide text-myth-ink-faint">It has crossed your mind</p>
              {suggestions.map((s) => <button key={s} type="button" className={`block ${quiet}`} onClick={() => setIdea(s)}>{s}</button>)}
            </div>
          )}
        </section>
      ))}

      {done.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-myth-ink-faint">Behind you</h2>
          {done.map((a) => (
            <div key={a.id}>
              <p className="font-medium text-myth-ink">{a.summary}</p>
              <p className="mt-1 text-sm text-myth-ink-muted">{a.outcome ?? 'It is done, and what came of it is not yet clear.'}</p>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
