'use client'

// src/app/error.tsx
//
// The app had no error boundary at all. Any throw in any client component
// unmounted the whole tree, so a player saw a white screen with no way
// back and nothing was recorded anywhere — which is exactly what happened
// to the one player who reported "it crashed once" and could tell us no
// more than that.
//
// Two jobs, in this order of importance: give the person a way out that
// is not "force-quit and hope", and tell us what broke.
//
// Deliberately NOT in MythOS's voice. Every other surface speaks as the
// game master of the world; this one must not, because a player needs to
// know the software failed rather than the fiction. Staying in character
// here would be the one place the voice actively misleads.

import { useEffect } from 'react'
import Link from 'next/link'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // Fire and forget. A reporting failure must not replace the error the
    // player is already looking at, so every outcome is swallowed.
    void fetch('/api/client-errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: error.message,
        stack: error.stack,
        digest: error.digest,
        path: typeof window !== 'undefined' ? window.location.pathname : '',
      }),
    }).catch(() => {})
  }, [error])

  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center px-6 text-center">
      <h1 className="font-serif text-2xl font-semibold text-myth-ink">
        Something broke on our side
      </h1>
      <p className="mt-3 max-w-md text-sm text-myth-ink-muted">
        Not your world — the page. Nothing you did has been lost, and the fault has been
        reported.
      </p>

      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        {/* `reset` re-renders the failed segment without a full reload, so
            a transient failure costs nothing. It is first because it is
            the cheapest thing that often works. */}
        <button
          type="button"
          onClick={reset}
          className="rounded-lg bg-myth-accent px-5 py-2.5 text-sm font-semibold text-myth-accent-ink"
        >
          Try again
        </button>
        <Link
          href="/campaigns"
          className="rounded-lg border border-myth-border px-5 py-2.5 text-sm text-myth-ink-muted"
        >
          Back to campaigns
        </Link>
      </div>

      {/* The digest is the only handle that ties this screen to a server
          log line. Shown plainly rather than hidden, so a player reporting
          a problem can quote something useful instead of "it crashed". */}
      {error.digest && (
        <p className="mt-8 font-mono text-[11px] text-myth-ink-faint">
          Reference: {error.digest}
        </p>
      )}
    </main>
  )
}
