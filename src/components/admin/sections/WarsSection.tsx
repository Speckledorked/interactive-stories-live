'use client'

import { type WhatIfField, WhatIfControls } from '@/components/admin/WhatIfControls'
import type { AdminTabKey } from '@/components/admin/AdminNav'
import { useState, useEffect } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import type { CampaignAdmin } from './useCampaignAdmin'

const WAR_WHAT_IF_FIELDS: WhatIfField[] = [
  // -100..100 matches the War_momentum_range DB CHECK, not the 0..100 stat
  // band — half the legal values are negative.
  { key: 'momentum', label: 'Momentum', min: -100, max: 100 },
  { key: 'attackerMilitaryTotal', label: 'Attacker military', min: 0, max: 10000 },
  { key: 'defenderMilitaryTotal', label: 'Defender military', min: 0, max: 10000 },
]

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useWars(admin: CampaignAdmin, activeTab: AdminTabKey) {
  const { campaignId, setError } = admin
  const [warsReasoning, setWarsReasoning] = useState<any[] | null>(null)
  const [warsReasoningLoading, setWarsReasoningLoading] = useState(false)
  const fetchWarsReasoning = async (warId?: string, overrides: Record<string, number> = {}) => {
    setWarsReasoningLoading(true)
    try {
      // #427: the wars route is campaign-wide, so a what-if has to name its
      // war. Without `warId` an override would rewrite every war on the
      // board and give the admin four answers with no signal which were
      // hypothetical.
      const params = new URLSearchParams()
      if (warId) params.set('warId', warId)
      for (const [key, value] of Object.entries(overrides)) params.set(key, String(value))
      const query = params.toString()
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/wars/reasoning${query ? `?${query}` : ''}`
      )
      if (response.ok) {
        const data = await response.json()
        setWarsReasoning(data.wars)
      } else {
        setError('Failed to load war reasoning')
      }
    } catch (err) {
      setError('Failed to load war reasoning')
    } finally {
      setWarsReasoningLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'wars' && warsReasoning === null && !warsReasoningLoading) {
      fetchWarsReasoning()
    }
  }, [activeTab])

  return { warsReasoning, warsReasoningLoading, fetchWarsReasoning }
}

export function WarsSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useWars> }) {
  const { warsReasoning, warsReasoningLoading, fetchWarsReasoning } = section

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Wars"
        description="Every currently escalating war, and why its momentum is moving the way it is. Momentum runs from -100 (decisive defender win) to +100 (decisive attacker win) — a war resolves once either side crosses ±60, or as a stalemate after 8 turns with no such swing."
      />
      {warsReasoningLoading && warsReasoning === null && (
        <p className="text-sm text-myth-ink-faint italic">Loading…</p>
      )}
      {warsReasoning !== null && warsReasoning.length === 0 && (
        <p className="text-sm text-myth-ink-faint italic">No wars are currently escalating.</p>
      )}
      {warsReasoning !== null && warsReasoning.length > 0 && (
        <div className="space-y-4">
          {warsReasoning.map((war) => {
            const momentumPercent = ((war.currentMomentum + 100) / 200) * 100
            return (
              <div key={war.warId} className="rounded-lg border border-myth-border p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="font-semibold text-myth-ink">{war.name}</h3>
                  <span className="text-xs text-myth-ink-faint">
                    {war.currentMomentum} → {war.projectedMomentum}
                  </span>
                </div>
                <p className="text-xs text-myth-ink-faint mt-1">
                  {war.attackerName} (military {war.attackerMilitaryTotal}) vs {war.defenderName} (military {war.defenderMilitaryTotal})
                </p>
                <div className="mt-2 h-2 w-full rounded-full bg-myth-surface-sunken overflow-hidden">
                  <div
                    className="h-full bg-myth-accent transition-all"
                    style={{ width: `${Math.max(0, Math.min(100, momentumPercent))}%` }}
                  />
                </div>
                <div className="mt-3 text-sm">
                  {war.reasoning.map((line: string, i: number) => (
                    <p key={i} className="mt-1 text-myth-ink-muted">{line}</p>
                  ))}
                </div>
                <WhatIfControls
                  fields={WAR_WHAT_IF_FIELDS}
                  actual={war.whatIf?.actual ?? {}}
                  overridden={war.whatIf?.overridden}
                  rejected={war.whatIf?.rejected}
                  busy={warsReasoningLoading}
                  onApply={(o) => fetchWarsReasoning(war.warId, o)}
                  onReset={() => fetchWarsReasoning()}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
