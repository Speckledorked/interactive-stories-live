'use client'

// src/app/global-error.tsx
//
// The backstop beneath error.tsx. This one catches a throw in the root
// layout itself, which error.tsx cannot — it lives inside that layout.
//
// It has to render its own <html> and <body>, because at this point the
// layout that would have provided them is the thing that failed. That
// also means no design tokens and no fonts are guaranteed, so the styling
// here is inline and self-contained on purpose rather than out of
// laziness: a stylesheet that failed to load is a plausible cause of
// being here at all.

import { useEffect } from 'react'

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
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
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#14110d',
          color: '#f2ece0',
          fontFamily: 'Georgia, serif',
          textAlign: 'center',
          padding: '0 1.5rem',
        }}
      >
        <h1 style={{ fontSize: '1.4rem', margin: 0 }}>Something broke on our side</h1>
        <p style={{ fontSize: '0.9rem', opacity: 0.75, maxWidth: '26rem', marginTop: '0.75rem' }}>
          The page failed to load. Nothing in your world has been lost.
        </p>
        <button
          type="button"
          onClick={reset}
          style={{
            marginTop: '1.75rem',
            padding: '0.7rem 1.4rem',
            fontSize: '0.9rem',
            borderRadius: '0.5rem',
            border: 'none',
            background: '#b084d6',
            color: '#1a1024',
            cursor: 'pointer',
          }}
        >
          Try again
        </button>
        {error.digest && (
          <p style={{ marginTop: '2rem', fontSize: '0.7rem', opacity: 0.5, fontFamily: 'monospace' }}>
            Reference: {error.digest}
          </p>
        )}
      </body>
    </html>
  )
}
