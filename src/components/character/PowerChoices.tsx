// What a rank is built on, to be tapped and never typed.

'use client'

import { useState } from 'react'

export interface PowerOption { id: string; name: string; description?: string | null }

/** More than this is a wall. The rest are one tap away. */
const AT_FIRST = 8

export function PowerChoices({ label, options, value, onChange }: {
  label: string
  options: PowerOption[]
  value: string | null
  onChange: (id: string) => void
}) {
  const [all, setAll] = useState(false)
  const chosen = options.find((o) => o.id === value)
  const first = options.slice(0, AT_FIRST)
  const shown = all ? options : chosen && !first.includes(chosen) ? [chosen, ...first.slice(1)] : first
  return (
    <div>
      <p className="mb-2 text-sm text-myth-ink-muted">{label}</p>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {shown.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={option.id === value}
            onClick={() => onChange(option.id)}
            className={`min-h-[44px] rounded-full border px-4 text-sm transition-colors ${
              option.id === value
                ? 'border-myth-accent bg-myth-accent/10 text-myth-ink'
                : 'border-myth-border bg-myth-surface-sunken text-myth-ink-muted hover:border-myth-ink-faint'
            }`}
          >
            {option.name}
          </button>
        ))}
        {shown.length < options.length && (
          <button type="button" onClick={() => setAll(true)} className="min-h-[44px] px-2 text-sm text-myth-ink-faint hover:text-myth-ink hover:underline">
            More
          </button>
        )}
      </div>
      {chosen?.description && <p className="mt-2 text-sm leading-relaxed text-myth-ink-muted">{chosen.description}</p>}
    </div>
  )
}
