// src/app/api/notifications/route.ts

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth } from '@/lib/auth'
import { NotificationService } from '@/lib/notifications/notification-service'
import { NOTIFICATION_ACTIONS, NOTIFICATION_KINDS, NOTIFICATION_VIEWS } from '@/lib/notifications/views'

const FilterSchema = z.object({
  view: z.enum(NOTIFICATION_VIEWS).default('inbox'),
  kind: z.enum(NOTIFICATION_KINDS).optional(),
  /** Only things that arrived at or before this moment. */
  until: z.coerce.date().optional(),
})

const ListSchema = FilterSchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** The last one already shown; the page starts after it. */
  after: z.string().optional(),
})

const ActionSchema = z.object({
  action: z.enum(NOTIFICATION_ACTIONS),
  // Either named ones, or everything a filter matches, so "select all" can
  // cover what has not been scrolled to.
  target: z.union([
    z.object({ ids: z.array(z.string()).min(1).max(500) }).strict(),
    FilterSchema.extend({ until: z.coerce.date() }).strict(),
  ]),
})

// GET /api/notifications - one page, newest first
export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const parsed = ListSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return NextResponse.json({ error: 'Invalid filter' }, { status: 400 })

    const { limit, after, ...filter } = parsed.data
    const [page, unread] = await Promise.all([
      NotificationService.list(user.userId, filter, limit + 1, after),
      NotificationService.getUnreadCount(user.userId),
    ])
    return NextResponse.json({ notifications: page.slice(0, limit), hasMore: page.length > limit, unread })
  } catch (error) {
    console.error('Error fetching notifications:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH /api/notifications - mark, archive, restore or delete one or many
export async function PATCH(request: NextRequest) {
  try {
    const user = await verifyAuth(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const parsed = ActionSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

    const changed = await NotificationService.apply(user.userId, parsed.data.action, parsed.data.target)
    const unread = await NotificationService.getUnreadCount(user.userId)
    // Other open tabs and devices show the same badge.
    await NotificationService.broadcastUnread(user.userId, unread)
    return NextResponse.json({ changed, unread })
  } catch (error) {
    console.error('Error updating notifications:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/notifications - Create test notification (dev only)
export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (process.env.NODE_ENV === 'production') {
      return NextResponse.json({ error: 'Not allowed in production' }, { status: 403 })
    }

    const { type, title, message, campaignId, priority, triggerSound } = await request.json()
    const notification = await NotificationService.createNotification({
      type: type || 'TURN_REMINDER',
      title: title || 'Test Notification',
      message: message || 'This is a test notification.',
      userId: user.userId,
      campaignId,
      priority: priority || 'NORMAL',
      triggerSound,
    })
    return NextResponse.json(notification)
  } catch (error) {
    console.error('Error creating notification:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
