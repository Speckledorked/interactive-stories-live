// src/lib/notifications/views.ts
//
// How the notifications panel divides things up. Pure, shared by the panel
// and the API so a filter can never mean two different things.
//
// DISMISSED is the archive: out of the inbox, kept until the person deletes
// it.

import type { NotificationStatus, NotificationType } from '@prisma/client'

export const NOTIFICATION_VIEWS = ['inbox', 'unread', 'archived'] as const
export type NotificationView = (typeof NOTIFICATION_VIEWS)[number]

export const VIEW_STATUSES: Record<NotificationView, NotificationStatus[]> = {
  inbox: ['UNREAD', 'READ'],
  unread: ['UNREAD'],
  archived: ['DISMISSED'],
}

export const NOTIFICATION_KINDS = ['world', 'story', 'messages', 'people'] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const KIND_LABELS: Record<NotificationKind, string> = {
  world: 'World news',
  story: 'Scenes and turns',
  messages: 'Messages and notes',
  people: 'Friends and invites',
}

/** Every type belongs to exactly one kind; a new one fails to compile here. */
const KIND_BY_TYPE: Record<NotificationType, NotificationKind> = {
  WORLD_EVENT: 'world',
  CAMPAIGN_MILESTONE: 'world',
  TURN_REMINDER: 'story',
  SCENE_CHANGE: 'story',
  SCENE_RESOLVED: 'story',
  AI_RESPONSE_READY: 'story',
  SAFETY_ALERT: 'story',
  MENTION: 'messages',
  WHISPER_RECEIVED: 'messages',
  NOTE_SHARED: 'messages',
  PLATFORM_ALERT: 'messages',
  FRIEND_REQUEST: 'people',
  CAMPAIGN_INVITE: 'people',
}

export const typesOfKind = (kind: NotificationKind) =>
  (Object.keys(KIND_BY_TYPE) as NotificationType[]).filter((type) => KIND_BY_TYPE[type] === kind)

export const NOTIFICATION_ACTIONS = ['read', 'unread', 'archive', 'restore', 'delete'] as const
export type NotificationAction = (typeof NOTIFICATION_ACTIONS)[number]

/** Whether something in this state still belongs in the view being shown. */
export const showsIn = (view: NotificationView, status: NotificationStatus) => VIEW_STATUSES[view].includes(status)

export const STATUS_AFTER: Record<Exclude<NotificationAction, 'delete'>, NotificationStatus> = {
  read: 'READ',
  unread: 'UNREAD',
  archive: 'DISMISSED',
  restore: 'READ',
}

/** Which heading a notification sits under, by the reader's own calendar. */
export function dayHeading(createdAt: Date, now: Date): string {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  // Rounded, because a day is 23 or 25 hours long twice a year.
  const daysAgo = Math.round((midnight(now) - midnight(createdAt)) / 86_400_000)
  if (daysAgo <= 0) return 'Today'
  if (daysAgo === 1) return 'Yesterday'
  if (daysAgo < 7) return 'Earlier this week'
  return createdAt.toLocaleDateString(undefined, {
    month: 'long',
    ...(createdAt.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}
