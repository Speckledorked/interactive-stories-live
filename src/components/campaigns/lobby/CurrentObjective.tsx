'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Crosshair } from 'lucide-react'
import { CompassMark } from '@/components/ui/compass-mark'
import CharacterAvatar from '@/components/character/CharacterAvatar'
import { authenticatedFetch } from '@/lib/clientAuth'

interface Quest {
  id: string
  name: string
  description: string
  objective: string | null
  givenBy: string | null
  giverPortraitUrl?: string | null
  status: string
  updatedAt: string
}

// Surfaces the player's active quest as a concrete "what to do next"
// pointer, distinct from WorldChronicle's atmosphere prose below it.
// Reuses the existing member-facing quest log route (no new backend) —
// picks the first ACTIVE entry from its updatedAt-desc order, i.e. the
// most recently touched active quest, as a reasonable proxy for "current
// focus" without new query logic. Self-fetching, same pattern as
// CampaignHero's own polling — renders nothing while loading or when
// there's no active quest, same graceful-degradation convention as
// WorldGlance/WorldChronicle.
export function CurrentObjective({ campaignId }: { campaignId: string }) {
  const [quest, setQuest] = useState<Quest | null | undefined>(undefined)

  useEffect(() => {
    authenticatedFetch(`/api/campaigns/${campaignId}/quests`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const active = (data?.quests as Quest[] | undefined)?.find((q) => q.status === 'ACTIVE')
        setQuest(active ?? null)
      })
      .catch(() => setQuest(null))
  }, [campaignId])

  if (!quest) return null

  return (
    <div className="relative overflow-hidden rounded-xl border border-l-4 border-myth-border border-l-myth-accent bg-gradient-to-r from-myth-accent/10 to-myth-surface p-5">
      <CompassMark className="pointer-events-none absolute -right-8 top-1/2 h-44 w-44 -translate-y-1/2 text-myth-accent/10" />
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          {quest.givenBy && quest.giverPortraitUrl ? (
            <CharacterAvatar name={quest.givenBy} imageUrl={quest.giverPortraitUrl} size="xl" />
          ) : (
            <Crosshair className="mt-0.5 h-6 w-6 flex-shrink-0 text-myth-accent" />
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium text-myth-accent">Current Objective</p>
            <h2 className="mt-0.5 font-display text-xl font-semibold text-myth-ink">{quest.name}</h2>
            <p className="mt-1 text-sm text-myth-ink-muted">{quest.objective || quest.description}</p>
            {quest.givenBy && <p className="mt-2 text-xs text-myth-ink-faint">Given by {quest.givenBy}</p>}
          </div>
        </div>
        <Link
          href={`/campaigns/${campaignId}/quests`}
          className="inline-flex min-h-[44px] flex-shrink-0 items-center justify-center gap-2 rounded-full border border-myth-accent/60 bg-myth-surface px-5 text-sm font-medium text-myth-ink transition-colors hover:border-myth-accent hover:bg-myth-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-myth-accent"
        >
          View Details
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </div>
  )
}
