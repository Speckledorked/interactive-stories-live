// src/components/notifications/NotificationPanel.tsx
//
// Everything you have been told, newest first, grouped by day. Rows can be
// worked through one at a time or in bulk: read, unread, archive, delete.

'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { NotificationStatus } from '@prisma/client'
import { Archive, ArchiveRestore, Inbox, Mail, MailOpen, Settings, Trash2, X } from 'lucide-react'
import { getPusherClient } from '@/lib/realtime/pusher-client'
import { userChannel } from '@/lib/realtime/channels'
import { authenticatedFetch } from '@/lib/clientAuth'
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Select } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Tabs } from '@/components/ui/tabs'
import { FOCUS_RING, cn } from '@/components/ui/styles'
import { NOTIFICATION_ICONS, NOTIFICATION_FALLBACK_ICON } from '@/lib/ui/icons'
import {
  KIND_LABELS, NOTIFICATION_KINDS, STATUS_AFTER, dayHeading, showsIn,
  type NotificationAction, type NotificationKind, type NotificationView,
} from '@/lib/notifications/views'

interface Notification {
  id: string
  type: string
  title: string
  message: string
  status: NotificationStatus
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
  actionUrl?: string | null
  createdAt: string
  campaign?: { id: string; title: string } | null
}

interface NotificationPanelProps {
  userId: string
  isOpen: boolean
  onClose: () => void
  /** The bell's count, which this panel keeps in step. */
  unread: number
  onUnreadChange: (unread: number) => void
}

const PAGE = 30
const EMPTY: Record<NotificationView, string> = {
  inbox: 'Nothing new to tell you.',
  unread: 'You have read everything.',
  archived: 'Nothing archived.',
}

export default function NotificationPanel(props: NotificationPanelProps) {
  return (
    <Dialog open={props.isOpen} onOpenChange={(open) => { if (!open) props.onClose() }}>
      <DialogContent placement="right" hideClose>
        <PanelBody {...props} />
      </DialogContent>
    </Dialog>
  )
}

function PanelBody({ userId, onClose, unread, onUnreadChange }: NotificationPanelProps) {
  const router = useRouter()
  const [view, setView] = useState<NotificationView>('inbox')
  const [kind, setKind] = useState<NotificationKind | ''>('')
  const [items, setItems] = useState<Notification[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  // "Everything in this view", including what has not been scrolled to.
  const [everything, setEverything] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Only the newest request may write to the list: switching views quickly
  // must not let a slow earlier answer land in the wrong one.
  const latest = useRef(0)
  const shown = useRef(PAGE)

  const load = useCallback(async (after?: string) => {
    const request = ++latest.current
    const params = new URLSearchParams({ view, limit: String(after ? PAGE : Math.min(100, shown.current)) })
    if (kind) params.set('kind', kind)
    if (after) params.set('after', after)
    try {
      const response = await authenticatedFetch(`/api/notifications?${params}`)
      if (!response.ok) throw new Error(String(response.status))
      const data = await response.json()
      if (request !== latest.current) return
      setItems((current) => {
        const next = after ? [...(current ?? []), ...data.notifications] : data.notifications
        shown.current = Math.max(PAGE, next.length)
        return next
      })
      setHasMore(data.hasMore)
      onUnreadChange(data.unread)
      setError('')
    } catch {
      if (request !== latest.current) return
      setItems((current) => current ?? [])
      setError('Could not load your notifications.')
    }
  }, [view, kind, onUnreadChange])

  const clearSelection = () => {
    setSelected(new Set())
    setEverything(false)
    setConfirmingDelete(false)
  }

  useEffect(() => {
    shown.current = PAGE
    setItems(null)
    clearSelection()
    load()
  }, [load])

  useRealtimeReconnect(() => { load() })

  useEffect(() => {
    const channel = getPusherClient()?.subscribe(userChannel(userId))
    if (!channel) return
    const onReceived = (notification: { type: string }) => {
      load()
      void playSound(notification.type)
    }
    channel.bind('notification-received', onReceived)
    // Unbind only: the bell listens on this same channel.
    return () => { channel.unbind('notification-received', onReceived) }
  }, [userId, load])

  const act = async (action: NotificationAction, ids?: string[]) => {
    if (!items || busy) return
    const target = ids
      ? { ids }
      : everything
        ? { view, ...(kind ? { kind } : {}), until: items[0].createdAt }
        : { ids: [...selected] }
    setBusy(true)
    setError('')
    try {
      const response = await authenticatedFetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, target }),
      })
      if (!response.ok) throw new Error(String(response.status))
      onUnreadChange((await response.json()).unread)

      const touched = (id: string) => (ids ? ids.includes(id) : everything || selected.has(id))
      setItems((current) => (current ?? []).flatMap((item) => {
        if (!touched(item.id)) return [item]
        if (action === 'delete') return []
        const status = STATUS_AFTER[action]
        return showsIn(view, status) ? [{ ...item, status }] : []
      }))
      if (ids) {
        setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))))
      } else {
        clearSelection()
      }
      await load()
    } catch {
      setError('That did not go through. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const open = (item: Notification) => {
    if (item.status === 'UNREAD') void act('read', [item.id])
    if (item.actionUrl) {
      router.push(item.actionUrl)
      onClose()
    }
  }

  const list = items ?? []
  const isSelected = (id: string) => everything || selected.has(id)
  const allSelected = list.length > 0 && list.every((item) => isSelected(item.id))
  const count = everything ? list.length : selected.size
  const anySelected = count > 0
  // With older ones selected but not loaded, there may be some of either.
  const has = (status: NotificationStatus) =>
    (everything && hasMore) || list.some((item) => item.status === status && isSelected(item.id))

  const toggle = (id: string) => {
    const next = new Set(everything ? list.map((item) => item.id) : selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setEverything(false)
    setSelected(next)
    setConfirmingDelete(false)
  }

  const toggleAll = () => {
    if (allSelected) return clearSelection()
    setSelected(new Set(list.map((item) => item.id)))
    setEverything(hasMore)
  }

  const countLabel = everything && hasMore ? 'All selected' : `${count} selected`

  return (
    <>
      <div className="flex items-center gap-1 border-b border-myth-border py-2 pl-4 pr-2">
        <DialogTitle className="flex-1">
          Notifications
          {unread > 0 && <span className="ml-2 font-sans text-sm font-normal text-myth-ink-faint">{unread} unread</span>}
        </DialogTitle>
        <Link
          href="/settings"
          aria-label="Notification settings"
          title="Notification settings"
          onClick={onClose}
          className={cn('inline-flex h-11 w-11 items-center justify-center rounded-lg text-myth-ink-muted hover:text-myth-ink', FOCUS_RING)}
        >
          <Settings className="h-5 w-5" />
        </Link>
        <IconButton icon={X} label="Close notifications" onClick={onClose} />
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <Tabs
          variant="pill"
          aria-label="Which notifications to show"
          value={view}
          onChange={setView}
          items={[
            { key: 'inbox', label: 'Inbox' },
            { key: 'unread', label: 'Unread' },
            { key: 'archived', label: 'Archived' },
          ]}
        />
        <Select
          wrapperClassName="min-w-[9rem] flex-1"
          aria-label="What kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as NotificationKind | '')}
        >
          <option value="">Everything</option>
          {NOTIFICATION_KINDS.map((key) => <option key={key} value={key}>{KIND_LABELS[key]}</option>)}
        </Select>
      </div>

      {list.length > 0 && (
        <div className="flex min-h-[3.25rem] items-center gap-1 border-y border-myth-border bg-myth-surface-sunken py-1 pl-4 pr-2">
          {confirmingDelete ? (
            <>
              <p className="flex-1 text-sm text-myth-ink">
                {everything && hasMore ? 'Delete all of them for good?' : `Delete ${count} for good?`}
              </p>
              <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>Keep</Button>
              <Button variant="danger" size="sm" loading={busy} onClick={() => act('delete')}>Delete</Button>
            </>
          ) : (
            <>
              <Checkbox
                wrapperClassName="flex-1 items-center"
                className="mt-0"
                checked={allSelected}
                ref={(node) => { if (node) node.indeterminate = anySelected && !allSelected }}
                onChange={toggleAll}
                label={anySelected ? countLabel : 'Select all'}
              />
              {anySelected && (
                <>
                  {view !== 'archived' && has('UNREAD') && (
                    <IconButton icon={MailOpen} label="Mark as read" disabled={busy} onClick={() => act('read')} />
                  )}
                  {view !== 'archived' && has('READ') && (
                    <IconButton icon={Mail} label="Mark as unread" disabled={busy} onClick={() => act('unread')} />
                  )}
                  {view === 'archived'
                    ? <IconButton icon={ArchiveRestore} label="Move back to inbox" disabled={busy} onClick={() => act('restore')} />
                    : <IconButton icon={Archive} label="Archive" disabled={busy} onClick={() => act('archive')} />}
                  <IconButton icon={Trash2} label="Delete" variant="danger" disabled={busy} onClick={() => setConfirmingDelete(true)} />
                </>
              )}
            </>
          )}
        </div>
      )}

      {error && <p role="alert" className="px-4 py-2 text-sm text-myth-danger">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6">
        {items === null ? (
          <div className="flex justify-center p-8"><Spinner className="h-8 w-8" /></div>
        ) : list.length === 0 && !error ? (
          <div className="p-10 text-center text-myth-ink-faint">
            <Inbox className="mx-auto mb-2 h-8 w-8" />
            <p>{kind && view === 'inbox' ? 'Nothing of this kind.' : EMPTY[view]}</p>
          </div>
        ) : (
          byDay(list).map(([heading, group]) => (
            <section key={heading} aria-label={heading}>
              <h3 className="px-4 pb-1 pt-4 text-xs font-semibold uppercase tracking-wider text-myth-ink-faint">{heading}</h3>
              <ul className="divide-y divide-myth-border">
                {group.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    selected={isSelected(item.id)}
                    archived={view === 'archived'}
                    busy={busy}
                    onToggle={() => toggle(item.id)}
                    onOpen={() => open(item)}
                    onMove={() => act(view === 'archived' ? 'restore' : 'archive', [item.id])}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        {hasMore && list.length > 0 && (
          <div className="p-4 text-center">
            <Button variant="secondary" size="sm" onClick={() => load(list[list.length - 1].id)}>Show older</Button>
          </div>
        )}
      </div>
    </>
  )
}

function Row({ item, selected, archived, busy, onToggle, onOpen, onMove }: {
  item: Notification
  selected: boolean
  archived: boolean
  busy: boolean
  onToggle: () => void
  onOpen: () => void
  onMove: () => void
}) {
  const Icon = NOTIFICATION_ICONS[item.type] ?? NOTIFICATION_FALLBACK_ICON
  const isUnread = item.status === 'UNREAD'
  // World news always carries the same title, so the campaign is what tells
  // one entry from the next.
  const headline = item.type === 'WORLD_EVENT' && item.campaign ? item.campaign.title : item.title
  const campaign = headline === item.campaign?.title ? null : item.campaign?.title

  return (
    <li className={cn('flex items-start gap-2 pl-4 pr-1', selected && 'bg-myth-accent/10')}>
      <Checkbox
        wrapperClassName="-ml-2 px-2 pt-3.5"
        checked={selected}
        onChange={onToggle}
        aria-label={`Select ${headline}: ${item.message}`}
      />
      <button type="button" onClick={onOpen} className={cn('min-w-0 flex-1 rounded py-3 text-left', FOCUS_RING)}>
        <span className="flex items-center gap-2">
          <Icon className="h-4 w-4 flex-shrink-0 text-myth-ink-faint" />
          <span className={cn('min-w-0 flex-1 truncate text-sm', isUnread ? 'font-semibold text-myth-ink' : 'text-myth-ink-muted')}>
            {headline}
          </span>
          {isUnread && (
            <span className={cn('h-2 w-2 flex-shrink-0 rounded-full', item.priority === 'URGENT' ? 'bg-myth-danger' : 'bg-myth-accent')}>
              <span className="sr-only">Unread</span>
            </span>
          )}
          <time dateTime={item.createdAt} className="flex-shrink-0 text-xs text-myth-ink-faint">{when(item.createdAt)}</time>
        </span>
        <span className={cn('mt-1 block whitespace-pre-line text-sm', isUnread ? 'text-myth-ink-muted' : 'text-myth-ink-faint')}>
          {item.message}
        </span>
        {campaign && <span className="mt-1 block truncate text-xs text-myth-ink-faint">{campaign}</span>}
      </button>
      <IconButton
        icon={archived ? ArchiveRestore : Archive}
        label={archived ? 'Move back to inbox' : 'Archive'}
        size="sm"
        disabled={busy}
        onClick={onMove}
      />
    </li>
  )
}

function byDay(items: Notification[]): Array<[string, Notification[]]> {
  const now = new Date()
  const groups = new Map<string, Notification[]>()
  for (const item of items) {
    const heading = dayHeading(new Date(item.createdAt), now)
    groups.set(heading, [...(groups.get(heading) ?? []), item])
  }
  return [...groups]
}

/** The heading says which day only for today and yesterday; the rest need a date. */
function when(createdAt: string): string {
  const date = new Date(createdAt)
  const heading = dayHeading(date, new Date())
  return heading === 'Today' || heading === 'Yesterday'
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

let soundEnabled: boolean | null = null

/** Plays this type's cue if the person has sound on. Failing is silent. */
async function playSound(type: string) {
  try {
    if (soundEnabled === null) {
      const response = await authenticatedFetch('/api/notifications/settings')
      soundEnabled = response.ok ? Boolean((await response.json()).soundEnabled) : false
    }
    if (!soundEnabled) return
    const { SoundService } = await import('@/lib/notifications/sound-service')
    await SoundService.playForNotificationType(type, 0.4)
  } catch {
    // Not chiming is not worth telling anyone about.
  }
}
