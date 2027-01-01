// src/app/updates/page.tsx
//
// Everything that has changed, one update a day. The homepage carries the
// most recent few; this is where they all live so that list can stay short
// as releases accumulate rather than slowly burying the pitch.
//
// A server component — unlike /help next door, which is a client page because
// its whole point is search. Everything folds with <details>, so it needs no
// script: one line per day, and one per change inside it.

import type { Metadata } from 'next'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'
import { releaseNotesByDay, type ReleaseNote } from '@/lib/releases/releaseNotes'

export const metadata: Metadata = {
  title: 'Updates — MythOS',
  description: 'What has changed in MythOS, and when.',
}

/** ISO date to something a person reads, without pulling in a date library. */
function readableDate(iso: string): string {
  const parsed = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

const SUMMARY = 'flex min-h-[44px] cursor-pointer list-none items-center gap-3 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-myth-border [&::-webkit-details-marker]:hidden'

function Notes({ notes }: { notes: ReleaseNote[] }) {
  return (
    <ul className="divide-y divide-myth-border">
      {notes.map((note) => (
        <li key={note.id}>
          <details className="group/note">
            <summary className={`${SUMMARY} py-2`}>
              <h3 className="min-w-0 flex-1 text-base text-myth-ink">{note.title}</h3>
              <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-myth-ink-faint transition-transform group-open/note:rotate-180" />
            </summary>
            <div className="space-y-3 pb-5 pr-7">
              {note.body.map((paragraph, j) => (
                <p key={j} className="text-sm leading-relaxed text-myth-ink-muted">{paragraph}</p>
              ))}
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

function Day({ version, date, notes, open }: { version: string; date: string; notes: ReleaseNote[]; open: boolean }) {
  return (
    <details open={open} className="group/day border-b border-myth-border">
      <summary className={`${SUMMARY} py-4`}>
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-display text-2xl text-myth-ink">{version}</span>
            <span className="text-base text-myth-ink-muted">{readableDate(date)}</span>
          </h2>
          <p className="mt-1 text-sm text-myth-ink-muted group-open/day:hidden">
            {notes.slice(0, 2).map((n) => n.title).join('. ')}
            {notes.length > 2 ? `, and ${notes.length - 2} more` : ''}
          </p>
        </div>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-myth-ink-faint transition-transform group-open/day:rotate-180" />
      </summary>
      <div className="pb-4 pl-4">
        <Notes notes={notes} />
      </div>
    </details>
  )
}

export default function UpdatesPage() {
  return (
    <div className="-mx-4 -my-8">
      <section className="px-4 py-16 sm:py-20">
        <div className="mx-auto max-w-3xl">
          <Link href="/" className="text-sm text-myth-ink-muted underline hover:text-myth-ink">
            ← MythOS
          </Link>
          <h1 className="mt-6 font-display text-3xl text-myth-ink sm:text-4xl">Updates</h1>
          <p className="mt-3 text-myth-ink-muted">
            What has changed, and when. Newest first.
          </p>

          <div className="mt-10 border-t border-myth-border">
            {releaseNotesByDay().map((day, i) => <Day key={day.date} {...day} open={i === 0} />)}
          </div>

          <p className="mt-16 border-t border-myth-border pt-8 text-sm text-myth-ink-faint">
            <Link href="/tutorial" className="underline hover:text-myth-ink-muted">
              How it works
            </Link>
            <span className="mx-3">·</span>
            <Link href="/help" className="underline hover:text-myth-ink-muted">
              Help
            </Link>
          </p>
        </div>
      </section>
    </div>
  )
}
