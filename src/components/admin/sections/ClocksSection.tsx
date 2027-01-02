'use client'

import { type WhatIfField, WhatIfControls } from '@/components/admin/WhatIfControls'
import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { FieldHelp } from '@/components/ui/field-help'
import { Checkbox } from '@/components/ui/checkbox'
import ClockProgress from '@/components/clock/ClockProgress'
import type { Clock } from './types'
import type { CampaignAdmin } from './useCampaignAdmin'
import { whatIfQuery } from './whatIfQuery'

const CLOCK_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'tension', label: 'Tension', min: 0, max: 100 },
  { key: 'currentTicks', label: 'Ticks', min: 0, max: 100 },
]

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useClocks(admin: CampaignAdmin) {
  const { campaignId, setSaving, setError, fetchData } = admin
  const [clockReasoning, setClockReasoning] = useState<Record<string, any>>({})
  const [clockReasoningLoading, setClockReasoningLoading] = useState<Record<string, boolean>>({})
  const [creatingClock, setCreatingClock] = useState(false)
  const handlePreviewClockReasoning = async (clockId: string, overrides: Record<string, number> = {}) => {
    setClockReasoningLoading(prev => ({ ...prev, [clockId]: true }))
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/clocks/${clockId}/reasoning${whatIfQuery(overrides)}`)
      if (response.ok) {
        const data = await response.json()
        setClockReasoning(prev => ({ ...prev, [clockId]: data }))
      } else {
        setError('Failed to preview clock reasoning')
      }
    } catch (err) {
      setError('Failed to preview clock reasoning')
    } finally {
      setClockReasoningLoading(prev => ({ ...prev, [clockId]: false }))
    }
  }
  const handleTickClock = async (clockId: string, action: 'tick' | 'untick') => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/clocks/${clockId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })

      if (!response.ok) throw new Error('Failed to update clock')
      
      await fetchData()
    } catch (err) {
      setError('Failed to update clock')
    }
  }
  const handleToggleClockVisibility = async (clock: Clock) => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/clocks/${clock.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...clock, isHidden: !clock.isHidden }),
      })

      if (!response.ok) throw new Error('Failed to update clock')
      
      await fetchData()
    } catch (err) {
      setError('Failed to update clock')
    }
  }
  const handleCreateClock = async (clockData: Partial<Clock>) => {
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/clocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clockData),
      })

      if (!response.ok) throw new Error('Failed to create clock')

      setCreatingClock(false)
      await fetchData()
    } catch (err) {
      setError('Failed to create clock')
    } finally {
      setSaving(false)
    }
  }

  return { clockReasoning, clockReasoningLoading, creatingClock, setCreatingClock, handlePreviewClockReasoning, handleTickClock, handleToggleClockVisibility, handleCreateClock }
}

export function ClocksSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useClocks> }) {
  const { clocks, saving } = admin
  const { clockReasoning, clockReasoningLoading, creatingClock, setCreatingClock, handlePreviewClockReasoning, handleTickClock, handleToggleClockVisibility, handleCreateClock } = section

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Threads"
        description="Countdowns the world tick advances on its own — ambitions, threats, and schemes moving toward a consequence whether or not anyone acts. A thread's pace comes from whatever it's actually tied to (a faction's own strength, a linked faction's instability, a joint NPC scheme) or, with no tie at all, its category and the campaign's current tension. Click 'Why?' on any thread for that math."
      />
      <Button
        variant="primary"
        onClick={() => setCreatingClock(true)}
      >
        + Create Thread
      </Button>

      {creatingClock && (
        <div className="rounded-lg border border-myth-border p-4 bg-myth-surface-sunken">
          <h3 className="font-semibold text-myth-ink mb-3">Create New Thread</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const formData = new FormData(e.currentTarget)
              handleCreateClock({
                name: formData.get('name') as string,
                description: formData.get('description') as string || undefined,
                maxTicks: parseInt(formData.get('maxTicks') as string) || 4,
                currentTicks: 0,
                category: formData.get('category') as string || undefined,
                isHidden: formData.get('isHidden') === 'on',
                consequence: formData.get('consequence') as string || undefined,
                gmNotes: formData.get('gmNotes') as string || undefined,
              })
            }}
            className="space-y-3"
          >
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Name *</label>
              <Input
                type="text"
                name="name"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Description</label>
              <Textarea
                name="description"
                rows={2}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Max Segments</label>
                <Input
                  type="number"
                  name="maxTicks"
                  min="1"
                  max="12"
                  defaultValue="4"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Category</label>
                <Input
                  type="text"
                  name="category"
                  placeholder="e.g., Threat, Progress"
                />
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <label className="block text-sm font-medium text-myth-ink-muted">Consequence (when filled)</label>
                <FieldHelp
                  what="What happens in the fiction once this thread fills all its segments — MythOS reads this to narrate the payoff."
                  whoItAffects="How the story responds automatically when the thread completes."
                  whenToUse="Any thread where reaching full should trigger a specific narrative beat."
                />
              </div>
              <Textarea
                name="consequence"
                rows={2}
                placeholder="What happens when this thread fills..."
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Host Notes</label>
              <Textarea
                name="gmNotes"
                rows={2}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Checkbox
                wrapperClassName="h-4 w-4"
                name="isHidden"
                id="isHidden"
              />
              <label htmlFor="isHidden" className="block text-sm text-myth-ink-muted">
                Hide from players
              </label>
              <FieldHelp
                what="Hidden threads tick and matter mechanically, but players never see them or their progress — only you do."
                whoItAffects="Whether this thread appears on the players' story/wiki views."
                whenToUse="Tracking a secret threat or countdown players shouldn't see coming."
              />
            </div>
            <div className="flex space-x-2">
              <Button
                variant="primary"
                type="submit"
                disabled={saving}
              >
                {saving ? 'Creating...' : 'Create'}
              </Button>
              <Button
                variant="secondary"
                type="button"
                onClick={() => setCreatingClock(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {clocks.map((clock) => (
          <div key={clock.id}>
            <ClockProgress
              name={clock.name}
              current={clock.currentTicks}
              max={clock.maxTicks}
              description={clock.description || undefined}
              consequence={clock.consequence || undefined}
              size="md"
              isHidden={clock.isHidden}
              onTick={
                clock.currentTicks < clock.maxTicks
                  ? () => handleTickClock(clock.id, 'tick')
                  : undefined
              }
            />
            <div className="mt-2 flex gap-2">
              <Button
                variant="secondary" size="sm" fullWidth
                onClick={() => handleTickClock(clock.id, 'untick')}
                disabled={clock.currentTicks <= 0}
              >
                - Remove Tick
              </Button>
              <Button
                variant="secondary" size="sm" fullWidth
                onClick={() => handleToggleClockVisibility(clock)}
              >
                {clock.isHidden ? 'Show' : 'Hide'}
              </Button>
            </div>
            <Button
              variant="secondary" size="sm" fullWidth
              className="mt-2"
              onClick={() => handlePreviewClockReasoning(clock.id)}
              disabled={clockReasoningLoading[clock.id]}
            >
              {clockReasoningLoading[clock.id] ? 'Thinking…' : 'Why?'}
            </Button>
            {clockReasoning[clock.id] && (
              <div className="mt-2 rounded-md border border-myth-border bg-myth-surface-sunken p-3 text-sm">
                <p className="font-medium text-myth-ink">
                  Next turn: {clock.currentTicks} → {clockReasoning[clock.id].projectedTicks}
                  {' '}(+{clockReasoning[clock.id].projectedAdvance})
                </p>
                {clockReasoning[clock.id].reasoning.map((line: string, i: number) => (
                  <p key={i} className="mt-1 text-myth-ink-muted">{line}</p>
                ))}
                <WhatIfControls
                  fields={CLOCK_WHAT_IF_FIELDS}
                  actual={clockReasoning[clock.id].whatIf?.actual ?? {}}
                  overridden={clockReasoning[clock.id].whatIf?.overridden}
                  rejected={clockReasoning[clock.id].whatIf?.rejected}
                  busy={clockReasoningLoading[clock.id]}
                  onApply={(o) => handlePreviewClockReasoning(clock.id, o)}
                  onReset={() => handlePreviewClockReasoning(clock.id)}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
