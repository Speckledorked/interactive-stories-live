'use client'

import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

/** A section put away behind its title on a phone. From `sm` up it is simply there. */
export function PhoneFold({ title, hint, className = '', children }: {
  title: string
  /** A few words on what is inside. */
  hint?: string
  className?: string
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <section className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-[52px] w-full items-center justify-between gap-3 border-b border-myth-border text-left touch-manipulation sm:hidden"
      >
        <span className="min-w-0">
          <span className="font-display text-lg font-semibold text-myth-ink">{title}</span>
          {hint && <span className="ml-2 text-sm text-myth-ink-muted">{hint}</span>}
        </span>
        <ChevronDown className={`h-5 w-5 flex-shrink-0 text-myth-ink-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className={`${open ? 'pt-4' : 'hidden'} sm:block sm:pt-0`}>{children}</div>
    </section>
  )
}
