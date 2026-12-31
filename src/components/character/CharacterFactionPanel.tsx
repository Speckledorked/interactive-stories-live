// Ruling a faction: what its people have put to you, its laws, its direction,
// and who stands where. Shown for each faction the character leads.
//
// Fetches for itself, like the panels beside it: anybody may open the sheet,
// and this is for the character's player.

'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Compass, Crown, Scale, Users } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import type { Answer } from '@/lib/game/laws'
import type { RuleSheet } from '@/lib/game/rule'

const GOALS: Array<{ goal: string; label: string; means: string }> = [
  { goal: 'EXPAND', label: 'Expand', means: 'Take new ground.' },
  { goal: 'DEFEND', label: 'Defend', means: 'Hold what you have.' },
  { goal: 'ENRICH', label: 'Grow rich', means: 'Fill the stores.' },
  { goal: 'DESTABILIZE_RIVAL', label: 'Undermine a rival', means: 'Work against whoever stands against you.' },
  { goal: 'CONSOLIDATE', label: 'Regroup', means: 'Mend what is fraying inside.' },
]
/** These cannot be taken back, so they ask twice. */
const ASK_TWICE: Answer[] = ['FACE', 'CAST_OUT', 'STEP_DOWN']
const MOOD_TONE: Record<string, string> = { Restless: 'text-myth-warn', Disloyal: 'text-myth-danger' }

type Decision = { goal: string } | { law: string; enact: boolean } | { matterId: string; answer: Answer }

export default function CharacterFactionPanel({ campaignId, characterId }: { campaignId: string; characterId: string }) {
  const url = `/api/campaigns/${campaignId}/characters/${characterId}/faction`
  const [sheets, setSheets] = useState<RuleSheet[]>([])
  const [news, setNews] = useState<string[]>([])
  const [error, setError] = useState<{ factionId: string; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const top = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const response = await authenticatedFetch(url)
    if (response.ok) setSheets((await response.json()).factions ?? [])
  }, [url])

  useEffect(() => {
    // Extra to the sheet, so a failure leaves it out instead of a banner.
    load().catch(() => {})
  }, [load])

  // The notification that brings a player here points at a section that was
  // not on the page yet when the browser looked for it.
  const loaded = sheets.length > 0
  useEffect(() => {
    if (loaded && window.location.hash === '#faction') top.current?.scrollIntoView()
  }, [loaded])

  const decide = async (factionId: string, decision: Decision) => {
    setBusy(true)
    setError(null)
    setNews([])
    try {
      const response = await authenticatedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ factionId, ...decision }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'That did not work')
      setSheets(data.factions)
      setNews(data.news)
    } catch (e) {
      setError({ factionId, text: e instanceof Error ? e.message : 'That did not work' })
    } finally {
      setBusy(false)
    }
  }

  if (sheets.length === 0 && news.length === 0) return null
  return (
    <div id="faction" ref={top} className="scroll-mt-32">
      {news.length > 0 && (
        <div role="status" className="mt-6 space-y-1 rounded-lg border border-myth-border bg-myth-surface p-4 text-sm text-myth-ink">
          {news.map((line) => <p key={line}>{line}</p>)}
        </div>
      )}
      {sheets.map((sheet) => (
        <Faction key={sheet.faction.id} sheet={sheet} busy={busy} error={error?.factionId === sheet.faction.id ? error.text : null} decide={(d) => decide(sheet.faction.id, d)} />
      ))}
    </div>
  )
}

function Heading({ icon: Icon, children }: { icon: typeof Crown; children: React.ReactNode }) {
  return (
    <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-myth-ink">
      <Icon className="h-4 w-4 text-myth-accent" />
      {children}
    </h3>
  )
}

function Faction({ sheet, busy, error, decide }: { sheet: RuleSheet; busy: boolean; error: string | null; decide: (d: Decision) => void }) {
  const { faction, yours, laws, people, camps, matter, past } = sheet
  const [sure, setSure] = useState<Answer | null>(null)
  const goal = GOALS.find((g) => g.goal === faction.goal)

  const answer = (a: Answer) => {
    if (ASK_TWICE.includes(a) && sure !== a) return setSure(a)
    setSure(null)
    if (matter) decide({ matterId: matter.id, answer: a })
  }

  return (
    <section className="mt-6 rounded-lg border border-myth-border bg-myth-surface p-5">
      <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-myth-ink-faint">You lead</h2>
      <p className="mb-5 break-words font-display text-xl text-myth-ink">{faction.name}</p>

      {matter && (
        <div className="mb-6 rounded-lg border border-myth-accent bg-myth-surface-sunken p-4">
          <p className="break-words text-sm text-myth-ink"><strong>{matter.who}</strong> {matter.says}</p>
          {matter.sides && (
            <dl className="mt-3 space-y-1 text-xs text-myth-ink-muted">
              <Side label="With you" names={matter.sides.withYou} />
              <Side label="With them" names={matter.sides.withThem} />
              <Side label="Not saying" names={matter.sides.undecided} />
            </dl>
          )}
          {yours && (
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {matter.answers.map((a) => (
                <li key={a.answer}>
                  <Button size="sm" fullWidth variant={sure === a.answer ? 'danger' : 'secondary'} disabled={busy} onClick={() => answer(a.answer)}>
                    {sure === a.answer ? `${a.label}: are you sure?` : a.label}
                  </Button>
                  <p className="mt-1 text-xs text-myth-ink-muted">{a.means}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p role="alert" className="mb-4 text-sm text-myth-danger">{error}</p>}

      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <Heading icon={Scale}>Laws</Heading>
          <ul className="space-y-2">
            {[...laws].sort((a, b) => Number(b.standing) - Number(a.standing)).map((law) => (
              <li key={law.kind} className={`rounded-lg border p-3 ${law.standing ? 'border-myth-accent bg-myth-surface-sunken' : 'border-myth-border'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-myth-ink">{law.label}{law.standing && <span className="ml-2 text-xs font-normal text-myth-accent">In force</span>}</p>
                    <p className="mt-1 text-xs text-myth-ink-muted">{law.does}</p>
                    <p className="mt-1 text-xs text-myth-ink-faint">
                      Pleases {law.pleases.join(' and ').toLowerCase()}. Angers {law.angers.join(' and ').toLowerCase()}.
                      {!law.standing && law.replaces && ` Replaces ${law.replaces.toLowerCase()}.`}
                    </p>
                  </div>
                  {yours && (
                    <Button size="sm" className="shrink-0" variant="secondary" disabled={busy} aria-label={`${law.standing ? 'End' : 'Bring in'} ${law.label.toLowerCase()}`} onClick={() => decide({ law: law.kind, enact: !law.standing })}>
                      {law.standing ? 'End it' : 'Bring in'}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-8">
          <div>
            <Heading icon={Compass}>Direction</Heading>
            <div className="flex flex-wrap gap-2">
              {GOALS.map((g) => (
                <Button key={g.goal} size="sm" variant={g.goal === faction.goal ? 'primary' : 'secondary'} aria-pressed={g.goal === faction.goal} disabled={busy || !yours} onClick={() => decide({ goal: g.goal })}>
                  {g.label}
                </Button>
              ))}
            </div>
            {goal && <p className="mt-2 text-xs text-myth-ink-muted">{goal.means}</p>}
          </div>

          <div>
            <Heading icon={Users}>Your people</Heading>
            {people.length === 0 && <p className="text-sm text-myth-ink-faint">Nobody of note has joined you yet.</p>}
            <ul className="space-y-3">
              {camps.filter((c) => people.some((p) => p.camp === c.camp)).map((c) => (
                <li key={c.camp}>
                  <p className="text-xs text-myth-ink-faint"><span className="font-medium text-myth-ink-muted">{c.label}</span> want {c.wants}</p>
                  <ul className="mt-1 space-y-1">
                    {people.filter((p) => p.camp === c.camp).map((p) => (
                      <li key={p.id} className="flex justify-between gap-3 text-sm">
                        <span className="min-w-0 break-words text-myth-ink">{p.name}</span>
                        <span className={`shrink-0 ${MOOD_TONE[p.mood] ?? 'text-myth-ink-muted'}`}>{p.mood}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>

          {past.length > 0 && (
            <div>
              <Heading icon={Crown}>Settled</Heading>
              <ul className="space-y-1 text-xs text-myth-ink-muted">
                {past.map((p) => <li key={p.id} className="break-words">{p.text}. <span className="text-myth-ink-faint">{p.outcome}.</span></li>)}
              </ul>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function Side({ label, names }: { label: string; names: string[] }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 font-medium">{label}:</dt>
      <dd className="min-w-0 break-words">{names.length > 0 ? names.join(', ') : 'nobody'}</dd>
    </div>
  )
}
