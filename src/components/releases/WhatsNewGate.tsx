// What has changed since somebody was last here, shown once when they open the
// app. Mounted in the root layout beside OrientationGate, and like it fails
// silently: this is never worth blocking anybody over.
//
// `latest` comes from the server so that the notes themselves stay out of every
// page's bundle. Nothing is fetched unless it differs from what this device
// last saw.

'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { authenticatedFetch, getUser, isAuthenticated } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface News {
  notes: Array<{ id: string; title: string; gist: string }>
  more: number
}

const keyFor = (userId: string) => `ai_gm_updates_seen:${userId}`

export function WhatsNewGate({ latest }: { latest: string }) {
  const pathname = usePathname()
  const [news, setNews] = useState<News | null>(null)
  const asked = useRef<string | null>(null)

  const remember = useCallback((userId: string) => {
    try { localStorage.setItem(keyFor(userId), latest) } catch { /* private browsing */ }
    void authenticatedFetch('/api/user/updates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: latest }),
    }).catch(() => {})
  }, [latest])

  // On every page change, because signing in does not remount the layout.
  useEffect(() => {
    const userId = isAuthenticated() ? getUser()?.id : undefined
    if (!userId) return
    let stored: string | null = null
    try { stored = localStorage.getItem(keyFor(userId)) } catch { /* private browsing */ }
    if (stored === latest) return
    if (pathname === '/updates') {
      asked.current = userId
      setNews(null)
      remember(userId)
      return
    }
    if (asked.current === userId) return
    asked.current = userId
    void (async () => {
      try {
        const response = await authenticatedFetch('/api/user/updates')
        if (!response.ok) return
        const data = await response.json()
        // They may have opened the updates page, or signed out, meanwhile.
        if (data.later || getUser()?.id !== userId || window.location.pathname === '/updates') return
        if (data.notes.length === 0) remember(userId)
        else setNews(data)
      } catch {
        // Offline. It will keep.
      }
    })()
  }, [pathname, latest, remember])

  if (!news) return null
  const close = () => {
    setNews(null)
    const userId = getUser()?.id
    if (userId) remember(userId)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Since you were last here</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ul className="space-y-4">
            {news.notes.map((note) => (
              <li key={note.id}>
                <h3 className="font-medium text-myth-ink">{note.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-myth-ink-muted">{note.gist}</p>
              </li>
            ))}
          </ul>
          <p className="mt-5 text-sm">
            <Link href="/updates" onClick={close} className="inline-flex min-h-[44px] items-center text-myth-accent hover:underline">
              {news.more > 0 ? `Read about these and ${news.more} more` : 'Read more about these'}
            </Link>
          </p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={close}>Carry on</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
