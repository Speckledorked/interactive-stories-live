// What has changed since this person last looked, in short.
//
// GET  /api/user/updates - the newest few notes they have not been shown
// POST /api/user/updates - remember that they have been shown up to one

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth'
import { handleRouteError } from '@/lib/api/errors'
import { RELEASE_NOTES, gistOf, notesSince } from '@/lib/releases/releaseNotes'

/** More than this is a page, not a panel. */
const MOST = 4

export async function GET(request: NextRequest) {
  try {
    const { userId } = await requireAuth(request)
    const user = await prisma.user.findUnique({
      where: { id: userId }, select: { lastUpdateSeen: true, orientationSeenAt: true, createdAt: true },
    })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    // Somebody still being told what this is should not be told what changed.
    if (!user.orientationSeenAt) return NextResponse.json({ later: true, notes: [], more: 0 })

    const notes = notesSince(user.lastUpdateSeen, user.createdAt)
    return NextResponse.json({
      notes: notes.slice(0, MOST).map((n) => ({ id: n.id, title: n.title, gist: gistOf(n) })),
      more: Math.max(0, notes.length - MOST),
    })
  } catch (error) {
    return handleRouteError(error, 'Get unseen updates error', 'Internal server error')
  }
}

export async function POST(request: NextRequest) {
  try {
    const { userId } = await requireAuth(request)
    const { seen } = await request.json()
    const place = (id: unknown) => RELEASE_NOTES.findIndex((n) => n.id === id)
    if (place(seen) < 0) return NextResponse.json({ error: 'No such update' }, { status: 400 })

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { lastUpdateSeen: true } })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    // A tab left open since an older release must not wind this back.
    const before = place(user.lastUpdateSeen)
    if (before < 0 || place(seen) < before) {
      await prisma.user.update({ where: { id: userId }, data: { lastUpdateSeen: seen } })
    }
    return NextResponse.json({ ok: true })
  } catch (error) {
    return handleRouteError(error, 'Mark updates seen error', 'Internal server error')
  }
}
