'use client'

// One button that brings an older world up to date with everything the game
// has learned to do since it was made.

import { useCallback, useEffect, useState } from 'react'
import { Check, CircleDashed, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { authenticatedFetch } from '@/lib/clientAuth'
import { STEP_LABELS, type WorldUpdateView } from '@/lib/game/worldUpdate/steps'

const POLL_MS = 5000

/** `quiet`: say nothing unless there is an update worth bringing up. */
export function WorldUpdateCard({ campaignId, quiet = false }: { campaignId: string; quiet?: boolean }) {
  const [view, setView] = useState<WorldUpdateView | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Once it has been run from here, stay to say how it went.
  const [followed, setFollowed] = useState(false)

  const ask = useCallback(async (start?: { retry: boolean }) => {
    const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-update`, start
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(start) } : undefined)
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.error || 'Could not check this world for updates')
    setView(data)
    if (data.job?.live) setFollowed(true)
  }, [campaignId])

  useEffect(() => { ask().catch((e) => { if (!quiet) setError(e.message) }) }, [ask, quiet])
  const live = view?.job?.live ?? false
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => { ask().catch(() => {}) }, POLL_MS)
    return () => clearInterval(timer)
  }, [live, ask])

  const start = async (retry: boolean) => {
    setStarting(true)
    setError(null)
    try { await ask({ retry }) } catch (e) { setError((e as Error).message) } finally { setStarting(false) }
  }

  if (!view) return error ? <p role="alert" className="text-sm text-myth-danger">{error}</p> : null
  if (quiet && !view.prompt && !followed) return null

  const { job, missing, retry } = view
  // A failure stays up until it is dealt with, whoever was watching.
  const report = job && (live || followed || retry) ? job : null
  const failed = report?.steps.some((s) => s.state === 'failed')
  const current = live ? job!.steps.find((s) => s.state === 'waiting')?.key : null

  return (
    <section aria-label="World update" className="rounded-lg border border-myth-border bg-myth-surface p-5">
      <h3 className="flex items-center gap-2 font-semibold text-myth-ink">
        <Sparkles aria-hidden="true" className="h-4 w-4 text-myth-accent" />
        {live ? 'Updating this world' : report ? (failed ? 'Part of the update did not work' : 'This world is up to date') : missing.length > 0 ? 'There is an update for this world' : 'This world is up to date'}
      </h3>
      <p className="mt-1 text-sm text-myth-ink-muted">
        {live ? 'This can take several minutes. You can leave this page and keep playing.'
          : report ? (retry ? 'What did not work is marked below. Trying again only repeats those parts.' : failed ? 'What did not work is marked below. Trying again would not change it.' : 'Reload the page to see what changed.')
          : missing.length > 0 ? 'The game can do things now that it could not when this world was made. This adds them all in one go. Your story, characters and factions stay as they are, though places may move on the map.'
          : 'It has everything the game can add to it.'}
      </p>

      {(report || missing.length > 0) && (
        <ul className={`mt-3 space-y-2 text-sm ${quiet && !report ? 'hidden sm:block' : ''}`} aria-live="polite">
          {(report ? report.steps : missing.map((key) => ({ key, state: 'waiting' as const, note: undefined as string | undefined }))).map((step) => (
            <li key={step.key} className="flex gap-2 text-myth-ink">
              <span className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center">
                {step.key === current ? <Spinner className="h-4 w-4" />
                  : step.state === 'done' ? <Check aria-label="Done" className="h-4 w-4 text-myth-success" />
                  : step.state === 'failed' ? <X aria-label="Did not work" className="h-4 w-4 text-myth-danger" />
                  : <CircleDashed aria-hidden="true" className="h-4 w-4 text-myth-ink-faint" />}
              </span>
              <span>
                {STEP_LABELS[step.key]}
                {step.note && <span className={`block ${step.state === 'failed' ? 'text-myth-danger' : 'text-myth-ink-muted'}`}>{step.note}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-myth-danger">{error}</p>}
      {!live && (retry
        ? <Button className="mt-4" onClick={() => start(true)} loading={starting}>Try again</Button>
        : !report && missing.length > 0 && <Button className="mt-4" onClick={() => start(false)} loading={starting}>Update this world</Button>)}
    </section>
  )
}
