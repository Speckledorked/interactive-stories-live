'use client'

// src/components/admin/SettingDisclosure.tsx
//
// A setting that states its current value in a sentence, and only unfolds
// into controls when you want to change it.
//
// The admin page had fourteen tabs, and one of them — labelled
// "Configuration" — held seven unrelated things at the same visual weight:
// two long textareas of creative direction set once at campaign creation,
// a moderation level, a generated theme that is not a setting at all, a
// health readout, two numeric simulation caps, and two feature toggles
// that cost real money per scene. Twenty-two inputs and thirteen
// checkboxes across the page, all expanded, all equally loud.
//
// The problem is not that the settings are wrong. It is that almost all of
// them are set once and never touched, so an open control is the wrong
// default: it asks for attention it does not need and buries the one or
// two that matter. Collapsed, the page becomes a list of statements about
// the campaign that can be read in one pass — which is also the fastest
// way to notice that something is set wrong.
//
// `summary` should therefore be the VALUE, not a description of the field:
// "Standard — genre-typical violence allowed", not "Choose a moderation
// level". A reader should not have to open anything to audit the campaign.

import { useState, useId } from 'react'
import { ChevronDown } from 'lucide-react'

export function SettingDisclosure({
  title,
  summary,
  children,
  defaultOpen = false,
  tone = 'normal',
}: {
  title: string
  /** The current value in plain words — read without opening anything. */
  summary: string
  children: React.ReactNode
  defaultOpen?: boolean
  /** `notable` marks a setting that is costing money or is off-default. */
  tone?: 'normal' | 'notable'
}) {
  const [open, setOpen] = useState(defaultOpen)
  const panelId = useId()

  return (
    <div className="rounded-lg border border-myth-border bg-myth-surface/50">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-myth-ink">{title}</span>
          <span
            className={`mt-0.5 block text-xs ${
              tone === 'notable' ? 'text-myth-accent' : 'text-myth-ink-faint'
            }`}
          >
            {summary}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-myth-ink-faint transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Unmounted rather than hidden: these panels hold textareas of
          several thousand characters, and a closed one should cost nothing
          to have on the page. */}
      {open && (
        <div id={panelId} className="border-t border-myth-border px-4 py-4">
          {children}
        </div>
      )}
    </div>
  )
}
