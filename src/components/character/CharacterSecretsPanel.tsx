// What a character is hiding, and what they have found out about others.
//
// Fetches for itself, for the reason CharacterKnowledgePanel does: anybody
// may open the sheet, and this is for its owner.

'use client'

import { useCallback, useEffect, useState } from 'react'
import { KeyRound, MessageCircleWarning, Search, VenetianMask, X } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { SecretsForPlayer } from '@/lib/game/secrets'
import type { CaughtLie } from '@/lib/game/lies'
import type { HoldForPlayer } from '@/lib/game/leverage'

type Sheet = SecretsForPlayer & { lies: CaughtLie[]; holds: HoldForPlayer[] }

interface Props {
  campaignId: string
  characterId: string
  /** Only the player may add to it. An admin just looks. */
  canAdd: boolean
}

export default function CharacterSecretsPanel({ campaignId, characterId, canAdd }: Props) {
  const url = `/api/campaigns/${campaignId}/characters/${characterId}/secrets`
  const [secrets, setSecrets] = useState<Sheet | null>(null)
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const [identity, setIdentity] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const send = useCallback(async (path: string, init?: RequestInit) => {
    const response = await authenticatedFetch(path, init)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'That did not work')
    setSecrets(data)
  }, [])

  useEffect(() => {
    // Extra to the sheet, so a failure leaves it out instead of a banner.
    send(url).catch(() => {})
  }, [send, url])

  const act = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work')
    } finally {
      setBusy(false)
    }
  }

  const add = () => act(async () => {
    await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, trueIdentity: identity }),
    })
    setText('')
    setIdentity('')
    setAdding(false)
  })

  if (!secrets) return null
  const { mine, known, suspected, lies, holds } = secrets
  const held = (id: string) => holds.filter((h) => h.secretId === id).map((h) => (
    <p key={h.text} className={`mt-2 break-words text-sm italic ${h.side === 'against' ? 'text-myth-danger' : 'text-myth-ink-muted'}`}>{h.text}</p>
  ))
  if (!canAdd && mine.length + known.length + suspected.length + lies.length === 0) return null

  return (
    <section id="secrets" className="mt-6 scroll-mt-20 rounded-lg border border-myth-border bg-myth-surface p-5">
      <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-myth-ink-faint">Secrets</h2>
      <p className="mb-5 text-sm text-myth-ink-muted">What you hide, and what you have found out. Only you and the campaign&apos;s admins can see this.</p>

      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-myth-ink">
            <VenetianMask className="h-4 w-4 text-myth-accent" />
            Yours
          </h3>
          <ul className="space-y-2">
            {mine.map((s) => (
              <li key={s.id} className="flex items-start gap-2 rounded-lg border border-myth-border bg-myth-surface-sunken p-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm text-myth-ink">{s.text}</p>
                  {s.trueIdentity && <p className="mt-1 break-words text-xs text-myth-ink-muted">Really {s.trueIdentity}</p>}
                  <p className={`mt-1 text-xs ${s.out ? 'text-myth-danger' : 'text-myth-ink-muted'}`}>
                    {s.out ? 'This is out.' : s.toldTo.length > 0 ? `Knows from you: ${s.toldTo.join(', ')}` : 'You have told nobody.'}
                  </p>
                  {held(s.id)}
                </div>
                {canAdd && s.canForget && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act(() => send(`${url}?secretId=${s.id}`, { method: 'DELETE' }))}
                    aria-label={`Remove: ${s.text}`}
                    className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center text-myth-ink-faint hover:text-myth-ink"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {mine.length === 0 && !adding && <p className="text-sm text-myth-ink-faint">You are hiding nothing yet.</p>}

          {canAdd && !adding && (
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => setAdding(true)}>Add a secret</Button>
          )}
          {adding && (
            <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); add() }}>
              <Textarea label="What are you hiding?" value={text} maxLength={300} rows={3} onChange={(e) => setText(e.target.value)} />
              <Input label="Your real name, if you go by a false one" value={identity} maxLength={120} onChange={(e) => setIdentity(e.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={busy || !text.trim()}>Keep it</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setAdding(false); setError(null) }}>Cancel</Button>
              </div>
            </form>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-myth-danger">{error}</p>}
        </div>

        <div className="space-y-6">
          <div>
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-myth-ink">
              <KeyRound className="h-4 w-4 text-myth-accent" />
              Found out
            </h3>
            {known.length === 0 ? (
              <p className="text-sm text-myth-ink-faint">Nothing yet.</p>
            ) : (
              <ul className="space-y-2">
                {known.map((s) => (
                  <li key={s.id} className="rounded-lg border border-myth-border bg-myth-surface-sunken p-3">
                    {s.about && <p className="text-xs font-medium text-myth-ink-muted">{s.about}</p>}
                    <p className="break-words text-sm text-myth-ink">{s.text}</p>
                    {s.trueIdentity && <p className="mt-1 break-words text-xs text-myth-ink-muted">Really {s.trueIdentity}</p>}
                    {(s.how || s.out) && (
                      <p className="mt-1 break-words text-xs text-myth-ink-muted">{[s.how, s.out && s.how !== 'It came out.' ? 'It is out now.' : null].filter(Boolean).join(' ')}</p>
                    )}
                    {held(s.id)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {suspected.length > 0 && (
            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-myth-ink">
                <Search className="h-4 w-4 text-myth-accent" />
                You suspect something
              </h3>
              <ul className="space-y-2">
                {suspected.map((s) => (
                  <li key={s.id} className="rounded-lg border border-dashed border-myth-border p-3">
                    {s.about && <p className="text-xs font-medium text-myth-ink-muted">{s.about}</p>}
                    <p className="break-words text-sm text-myth-ink-muted">{s.clue}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {lies.length > 0 && (
            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-myth-ink">
                <MessageCircleWarning className="h-4 w-4 text-myth-accent" />
                Lies you caught
              </h3>
              <ul className="space-y-2">
                {lies.map((l) => (
                  <li key={l.id} className="rounded-lg border border-myth-border bg-myth-surface-sunken p-3">
                    <p className="text-xs font-medium text-myth-ink-muted">{l.liar}</p>
                    <p className="break-words text-sm text-myth-ink">“{l.claim}”</p>
                    {l.how && <p className="mt-1 break-words text-xs text-myth-ink-muted">{l.how}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
