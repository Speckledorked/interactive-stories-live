// A passage about a character. Whoever it belongs to taps it to write in it;
// to anybody else it is just there to read.

'use client'

import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { WORD_LIMITS, type WordField } from '@/lib/game/wordLimits'

interface Props {
  field: WordField
  label: string
  text: string
  /** Asked where nothing is written yet. */
  invite: string
  /** What is there stays as it is, and more goes after it. */
  addOnly?: boolean
  /** Left out for somebody who may only read. Resolves to what went wrong, if anything. */
  onSave?: (field: WordField, text: string) => Promise<string | null>
}

export function OwnWords({ field, label, text, invite, addOnly = false, onSave }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const line = field === 'pronouns'
  const adds = addOnly && text !== ''
  const body = `whitespace-pre-line break-words leading-relaxed text-myth-ink-muted ${line ? 'text-sm' : ''}`

  if (!text && !onSave) return null

  const heading = !line && <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-myth-ink-faint">{label}</h3>

  if (draft === null) {
    return (
      <div>
        {heading}
        {onSave ? (
          <button
            type="button"
            onClick={() => setDraft(adds ? '' : text)}
            aria-label={`${text ? (adds ? 'Add to' : 'Change') : 'Write'} ${label.toLowerCase()}${text ? `: ${text}` : ''}`}
            className="group flex min-h-[44px] w-full items-start gap-2 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-myth-accent"
          >
            <span className={text ? body : 'italic text-myth-ink-faint'}>{text || invite}</span>
            <Pencil aria-hidden className="mt-1.5 h-3.5 w-3.5 flex-shrink-0 text-myth-ink-faint group-hover:text-myth-accent" />
          </button>
        ) : (
          <p className={body}>{text}</p>
        )}
      </div>
    )
  }

  const room = Math.max(0, WORD_LIMITS[field] - (adds ? text.length + 2 : 0))
  const close = () => { setDraft(null); setProblem(null) }
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const written = draft.trim()
    if (written === (adds ? '' : text.trim())) return close()
    setSaving(true)
    const wrong = await onSave!(field, adds ? `${text.trim()}\n\n${written}` : written)
    setSaving(false)
    if (wrong) setProblem(wrong)
    else close()
  }
  const shared = { autoFocus: true, 'aria-label': label, value: draft, error: problem ?? undefined, maxLength: Math.max(room, adds ? 0 : text.length) }

  return (
    <form onSubmit={save}>
      {heading}
      {adds && <p className={`mb-3 ${body}`}>{text}</p>}
      {line
        ? <Input {...shared} onChange={(e) => setDraft(e.target.value)} placeholder="they/them" />
        : <Textarea
            {...shared}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={adds ? 'What else is there to tell?' : invite}
            hint={adds ? 'The story has already drawn on this past, so you can add to it but not rewrite it.' : undefined}
          />}
      <div className="mt-2 flex gap-2">
        <Button type="submit" size="sm" loading={saving}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
      </div>
    </form>
  )
}
