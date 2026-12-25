// src/app/api/client-errors/route.ts
//
// Where a browser crash goes.
//
// Until this existed there was no error boundary anywhere in the app and
// no client-side reporting, so a throw in any client component unmounted
// the tree to a white screen and left no trace. A player reported "it
// crashed once" and there was nothing to look at — not a stack, not a
// route, not a timestamp. That is the gap this closes: the next one is
// diagnosable.
//
// Deliberately minimal. It takes a message, an optional stack and the
// route, and hands them to the same reportError the cron paths use. No
// user id, no campaign id, no request body of the failed call: a crash
// report is the one thing most likely to be read by someone who is not
// the player, and it should not become a channel for their world's
// contents.

import { NextRequest, NextResponse } from 'next/server'
import { reportError } from '@/lib/monitoring'

/** Caps, so a loop in a broken render cannot post a novel. */
const MAX_MESSAGE = 500
const MAX_STACK = 4000
const MAX_PATH = 200

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false }, { status: 400 })
    }

    const message = clip((body as Record<string, unknown>).message, MAX_MESSAGE)
    if (!message) return NextResponse.json({ ok: false }, { status: 400 })

    await reportError('client-crash', new Error(message), {
      path: clip((body as Record<string, unknown>).path, MAX_PATH),
      digest: clip((body as Record<string, unknown>).digest, 100),
      stack: clip((body as Record<string, unknown>).stack, MAX_STACK),
    })

    return NextResponse.json({ ok: true })
  } catch {
    // A failure to record a crash must never itself crash, and must never
    // tell the caller anything: this endpoint is unauthenticated by
    // necessity (the session may be exactly what broke).
    return NextResponse.json({ ok: false }, { status: 204 })
  }
}
