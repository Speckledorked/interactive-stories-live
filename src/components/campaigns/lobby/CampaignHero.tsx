// The campaign's banner: wide art with the title, premise, way into the
// story, and universe/turn/date over it.
//
// Always dark, in both themes (data-theme below): the text sits on artwork,
// so parchment colours would leave it unreadable.
//
// heroImageUrl is generated exactly once, at campaign creation
// (campaignCreation.ts) — a campaign created before that feature shipped,
// or whose generation failed, never gets a retroactive attempt. When
// isAdmin and there's no image yet, this renders a manual "Generate hero
// art" trigger (POST /api/campaigns/[id]/hero-image) instead, polling the
// campaign for a bounded window until the image is ready or generation
// fails. Until then a bundled landscape stands in.

'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { CalendarDays, Globe, Hourglass, Map as MapIcon } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { CampaignEntryCTA } from './CampaignEntryCTA'
import { Button } from '@/components/ui/button'

const POLL_INTERVAL_MS = 4000
const MAX_POLLS = 15 // ~60s

const DEFAULT_BANNER = '/images/lobby/default-banner.webp'

function MetaChip({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: string
}) {
  return (
    <div className="inline-flex items-center gap-2 rounded-lg border border-myth-border-strong bg-myth-canvas/75 px-3 py-1.5 text-sm">
      <Icon className="h-4 w-4 flex-shrink-0 text-myth-ink-muted" />
      <span className="text-myth-ink-muted">{label}</span>
      <span className="font-medium text-myth-ink">{value}</span>
    </div>
  )
}

export function CampaignHero({
  campaignId,
  title,
  description,
  universe,
  turnNumber,
  inGameDate,
  heroImageUrl,
  heroImageStatus,
  isAdmin = false,
  hasCharacter,
  onCreateCharacter,
}: {
  campaignId: string
  title: string
  description?: string
  universe?: string
  turnNumber: number
  inGameDate: string
  heroImageUrl?: string | null
  heroImageStatus?: string | null
  isAdmin?: boolean
  hasCharacter: boolean
  onCreateCharacter: () => void
}) {
  const [imageUrl, setImageUrl] = useState(heroImageUrl ?? null)
  const [status, setStatus] = useState(heroImageStatus ?? 'NONE')
  const pollCount = useRef(0)

  useEffect(() => {
    setImageUrl(heroImageUrl ?? null)
    setStatus(heroImageStatus ?? 'NONE')
  }, [heroImageUrl, heroImageStatus])

  useEffect(() => {
    if (status !== 'PENDING') return
    pollCount.current = 0

    const interval = setInterval(async () => {
      pollCount.current += 1
      try {
        const response = await authenticatedFetch(`/api/campaigns/${campaignId}`)
        if (response.ok) {
          const data = await response.json()
          const nextStatus = data?.campaign?.heroImageStatus
          if (nextStatus === 'READY') {
            setImageUrl(data.campaign.heroImageUrl ?? null)
            setStatus('READY')
            clearInterval(interval)
            return
          }
          if (nextStatus === 'FAILED') {
            setStatus('FAILED')
            clearInterval(interval)
            return
          }
        }
      } catch {
        // Transient poll failure — try again next tick rather than giving up.
      }
      if (pollCount.current >= MAX_POLLS) {
        clearInterval(interval)
        // Gave up without ever seeing READY/FAILED — leaving `status` stuck
        // on PENDING would show "Generating…" forever with no way to retry.
        setStatus('FAILED')
      }
    }, POLL_INTERVAL_MS)

    return () => clearInterval(interval)
  }, [status, campaignId])

  const handleGenerate = async () => {
    setStatus('PENDING')
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/hero-image`, { method: 'POST' })
      if (!response.ok) {
        setStatus('FAILED')
      }
    } catch {
      setStatus('FAILED')
    }
  }

  return (
    <div data-theme="dark" className="relative overflow-hidden rounded-xl border border-myth-border-strong bg-myth-canvas">
      {/* On a phone the art is a band with the text stacked beneath it:
          390px is too narrow to overlay a title legibly. From sm: up it
          fills the card. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- no next/image remote-host config exists; plain <img> matches the app's convention. */}
      <img
        src={imageUrl ?? DEFAULT_BANNER}
        alt=""
        className="aspect-video w-full object-cover sm:absolute sm:inset-0 sm:aspect-auto sm:h-full"
      />
      <div className="hidden bg-gradient-to-r from-myth-canvas/95 via-myth-canvas/60 to-transparent sm:absolute sm:inset-0 sm:block" />
      <div className="hidden bg-gradient-to-t from-myth-canvas/70 to-transparent sm:absolute sm:inset-x-0 sm:bottom-0 sm:block sm:h-1/2" />

      <Link
        href={`/campaigns/${campaignId}?tab=maps`}
        className="absolute right-4 top-4 z-10 hidden min-h-[44px] items-center gap-2 rounded-lg border border-myth-border-strong bg-myth-canvas/80 px-4 text-sm font-medium text-myth-ink transition-colors hover:border-myth-gold sm:inline-flex"
      >
        <MapIcon className="h-4 w-4" />
        World Map
      </Link>

      <div className="relative p-5 sm:max-w-[42rem] sm:px-8 sm:pb-6 sm:pt-16">
        <h1 className="break-words font-display text-4xl font-semibold leading-tight text-myth-ink sm:text-5xl xl:text-6xl">{title}</h1>
        {description && <p className="mt-3 line-clamp-3 font-display text-lg text-myth-ink">{description}</p>}
        <CampaignEntryCTA campaignId={campaignId} hasCharacter={hasCharacter} onCreateCharacter={onCreateCharacter} />
        <div className="mt-6 flex flex-wrap items-center gap-2">
          {universe && <MetaChip icon={Globe} label="Universe" value={universe} />}
          <MetaChip icon={Hourglass} label="Turn" value={String(turnNumber)} />
          <MetaChip icon={CalendarDays} label="Date" value={inGameDate} />
          {!imageUrl && isAdmin && (
            status === 'PENDING' ? (
              <p className="text-sm text-myth-ink-muted">Painting your banner…</p>
            ) : (
              <Button variant="secondary" size="sm" type="button" onClick={handleGenerate}>
                {status === 'FAILED' ? 'Couldn’t paint a banner. Try again' : 'Paint a banner for this world'}
              </Button>
            )
          )}
        </div>
      </div>
    </div>
  )
}
