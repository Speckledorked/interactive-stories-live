'use client'

import { type WhatIfField, WhatIfControls } from '@/components/admin/WhatIfControls'
import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldHelp } from '@/components/ui/field-help'
import type { Faction } from './types'
import type { CampaignAdmin } from './useCampaignAdmin'
import { whatIfQuery } from './whatIfQuery'

// #427: which inputs each preview lets an admin perturb. Mirrors the
// WhatIfSpec each route declares — a field the route doesn't open would
// render a control that silently changes nothing.
const FACTION_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'resources', label: 'Resources', min: 0, max: 100 },
  { key: 'stability', label: 'Stability', min: 0, max: 100 },
  { key: 'military', label: 'Military', min: 0, max: 100 },
]

// Keep in sync with FactionGoal in prisma/schema.prisma.
const FACTION_GOALS = ['EXPAND', 'DEFEND', 'ENRICH', 'DESTABILIZE_RIVAL', 'CONSOLIDATE'] as const

// Keep in sync with FactionArchetype in prisma/schema.prisma. Only used to
// pick which flavor list the world-sim ambition system draws from (see
// AMBITION_CATEGORY_OPTIONS in src/lib/game/tick/ambitionTick.ts) — it's
// cosmetic everywhere else.
const FACTION_ARCHETYPES: Array<{ value: string; label: string }> = [
  { value: 'GENERIC', label: 'Generic (guild, kingdom, house)' },
  { value: 'SECRET_SOCIETY', label: 'Secret Society' },
  { value: 'CRIMINAL', label: 'Criminal Organization' },
  { value: 'RELIGIOUS', label: 'Religious Order' },
  { value: 'MILITARY', label: 'Military Order' },
  { value: 'CORPORATION', label: 'Corporation' },
  { value: 'POLITICAL', label: 'Political Faction' },
]

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useFactions(admin: CampaignAdmin) {
  const { campaignId, setSaving, setError, fetchData } = admin
  // #94: per-entity "show your reasoning" previews for the faction/NPC
  // tabs, extending the tick dry-run preview's pattern below CRUD level —
  // keyed by entity id so multiple cards can each show their own result.
  const [factionReasoning, setFactionReasoning] = useState<Record<string, any>>({})
  const [factionReasoningLoading, setFactionReasoningLoading] = useState<Record<string, boolean>>({})
  const [editingFaction, setEditingFaction] = useState<string | null>(null)
  const [creatingFaction, setCreatingFaction] = useState(false)
  const handlePreviewFactionReasoning = async (factionId: string, overrides: Record<string, number> = {}) => {
    setFactionReasoningLoading(prev => ({ ...prev, [factionId]: true }))
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/factions/${factionId}/reasoning${whatIfQuery(overrides)}`)
      if (response.ok) {
        const data = await response.json()
        setFactionReasoning(prev => ({ ...prev, [factionId]: data }))
      } else {
        setError('Failed to preview faction reasoning')
      }
    } catch (err) {
      setError('Failed to preview faction reasoning')
    } finally {
      setFactionReasoningLoading(prev => ({ ...prev, [factionId]: false }))
    }
  }
  const handleUpdateFaction = async (faction: Faction) => {
    setSaving(true)
    
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/factions/${faction.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(faction),
      })

      if (!response.ok) throw new Error('Failed to update')
      
      setEditingFaction(null)
      await fetchData()
    } catch (err) {
      setError('Failed to update faction')
    } finally {
      setSaving(false)
    }
  }
  const handleCreateFaction = async (factionData: Partial<Faction>) => {
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/factions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(factionData),
      })

      if (!response.ok) throw new Error('Failed to create faction')

      setCreatingFaction(false)
      await fetchData()
    } catch (err) {
      setError('Failed to create faction')
    } finally {
      setSaving(false)
    }
  }

  return { factionReasoning, factionReasoningLoading, editingFaction, setEditingFaction, creatingFaction, setCreatingFaction, handlePreviewFactionReasoning, handleUpdateFaction, handleCreateFaction }
}

export function FactionsSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useFactions> }) {
  const { factions, setFactions, characters, saving } = admin
  const { factionReasoning, factionReasoningLoading, editingFaction, setEditingFaction, creatingFaction, setCreatingFaction, handlePreviewFactionReasoning, handleUpdateFaction, handleCreateFaction } = section

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Factions"
        description="Organizations that pursue their own goals turn over turn — reassessing strategy from their own resources/stability/military, drifting in disposition from their own history, and going to war with rivals when it serves them. Click 'Why?' on any faction to see the actual next reassessment, not a guess."
      />
      <Button
        variant="primary"
        onClick={() => setCreatingFaction(true)}
      >
        + Create Faction
      </Button>

      {creatingFaction && (
        <div className="rounded-lg border border-myth-border p-4 bg-myth-surface-sunken">
          <h3 className="font-semibold text-myth-ink mb-3">Create New Faction</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const formData = new FormData(e.currentTarget)
              handleCreateFaction({
                name: formData.get('name') as string,
                description: formData.get('description') as string || undefined,
                goals: formData.get('goals') as string || undefined,
                goal: formData.get('goal') as string || undefined,
                archetype: formData.get('archetype') as string || undefined,
                currentPlan: formData.get('currentPlan') as string || undefined,
                threatLevel: parseInt(formData.get('threatLevel') as string) || 1,
                resources: parseInt(formData.get('resources') as string) || 50,
                gmNotes: formData.get('gmNotes') as string || undefined,
                leaderCharacterId: (formData.get('leaderCharacterId') as string) || undefined,
                isDiscovered: formData.get('isDiscovered') === 'on',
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
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Goals</label>
              <Textarea
                name="goals"
                rows={2}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Simulation Goal</label>
                <Select
                  name="goal"
                  defaultValue="CONSOLIDATE"
                >
                  {FACTION_GOALS.map((g) => (
                    <option key={g} value={g}>{g.replace('_', ' ')}</option>
                  ))}
                </Select>
                <p className="text-xs text-myth-ink-faint mt-1">Drives what this faction pursues in the background each turn.</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Archetype</label>
                <Select
                  name="archetype"
                  defaultValue="GENERIC"
                >
                  {FACTION_ARCHETYPES.map((a) => (
                    <option key={a.value} value={a.value}>{a.label}</option>
                  ))}
                </Select>
                <p className="text-xs text-myth-ink-faint mt-1">Shapes the flavor of ambitions this faction pursues (e.g. tournament vs. coup).</p>
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Leader (Player Character)</label>
              <Select
                name="leaderCharacterId"
                defaultValue=""
              >
                <option value="">None (NPC-led)</option>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
              <p className="text-xs text-myth-ink-faint mt-1">If set, this faction&apos;s Simulation Goal is the player&apos;s call — the world tick won&apos;t reassess it automatically.</p>
            </div>
            <div className="flex items-center space-x-2">
              <Checkbox
                name="isDiscovered"
                id="faction-isDiscovered"
                defaultChecked
              />
              <label htmlFor="faction-isDiscovered" className="text-sm text-myth-ink-muted">
                Discovered by players — uncheck to build them in as hidden background lore until a scene actually reveals them
              </label>
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Current Plan</label>
              <Textarea
                name="currentPlan"
                rows={2}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <label className="block text-sm font-medium text-myth-ink-muted">Threat Level (1-5)</label>
                  <FieldHelp
                    what="How aggressively this faction's ambitions read to the world tick — higher threat factions push harder and get flagged more often."
                    whoItAffects="How often and how aggressively the world-tick simulation escalates this faction's plans."
                    whenToUse="Signal how dangerous or ambitious this faction should feel as the world moves on its own."
                  />
                </div>
                <Input
                  type="number"
                  name="threatLevel"
                  min="1"
                  max="5"
                  defaultValue="1"
                />
              </div>
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <label className="block text-sm font-medium text-myth-ink-muted">Resources (0-100)</label>
                  <FieldHelp
                    what="This faction's material/political capital — spent and regenerated by the world tick as it pursues its Simulation Goal."
                    whoItAffects="What this faction can attempt each turn; low resources constrain its ambitions."
                    whenToUse="Reflect how well-funded or depleted a faction currently is."
                  />
                </div>
                <Input
                  type="number"
                  name="resources"
                  min="0"
                  max="100"
                  defaultValue="50"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Host Notes</label>
              <Textarea
                name="gmNotes"
                rows={2}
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
                onClick={() => setCreatingFaction(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      {factions.map((faction) => (
        <div key={faction.id} className={`rounded-lg border border-myth-border p-4 ${faction.isActive === false ? 'opacity-50' : ''}`}>
          {editingFaction === faction.id ? (
            <div className="space-y-2">
              <Input
                value={faction.name}
                onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, name: e.target.value } : f))}
              />
              <Textarea
                value={faction.currentPlan || ''}
                onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, currentPlan: e.target.value } : f))}
                placeholder="Current Plan"
                rows={2}
              />
              <div className="flex space-x-4">
                <div>
                  <label className="text-xs">Threat Level</label>
                  <Input
                    wrapperClassName="w-20"
                    type="number"
                    min="1"
                    max="5"
                    value={faction.threatLevel}
                    onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, threatLevel: parseInt(e.target.value) } : f))}
                  />
                </div>
                <div>
                  <label className="text-xs">Resources</label>
                  <Input
                    wrapperClassName="w-20"
                    type="number"
                    min="0"
                    max="100"
                    value={faction.resources}
                    onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, resources: parseInt(e.target.value) } : f))}
                  />
                </div>
              </div>
              <div className="flex space-x-4">
                <div>
                  <label className="text-xs">Simulation Goal</label>
                  <Select
                    value={faction.goal || 'CONSOLIDATE'}
                    onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, goal: e.target.value } : f))}
                  >
                    {FACTION_GOALS.map((g) => (
                      <option key={g} value={g}>{g.replace('_', ' ')}</option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="text-xs">Archetype</label>
                  <Select
                    value={faction.archetype || 'GENERIC'}
                    onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, archetype: e.target.value } : f))}
                  >
                    {FACTION_ARCHETYPES.map((a) => (
                      <option key={a.value} value={a.value}>{a.label}</option>
                    ))}
                  </Select>
                </div>
              </div>
              <div>
                <label className="text-xs">Leader (Player Character)</label>
                <Select
                  value={faction.leaderCharacterId || ''}
                  onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, leaderCharacterId: e.target.value || null } : f))}
                >
                  <option value="">None (NPC-led)</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </Select>
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox
                  checked={faction.isDiscovered}
                  onChange={(e) => setFactions(factions.map(f => f.id === faction.id ? { ...f, isDiscovered: e.target.checked } : f))}
                />
                <label className="text-xs">Discovered by players</label>
              </div>
              <div className="flex space-x-2">
                <Button
                  variant="primary" size="sm"
                  onClick={() => handleUpdateFaction(faction)}
                  disabled={saving}
                >
                  Save
                </Button>
                <Button
                  variant="secondary" size="sm"
                  onClick={() => setEditingFaction(null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <div className="flex justify-between items-start">
                <div>
                  <h3 className="font-semibold text-myth-ink">
                    {faction.name}
                    {faction.isActive === false && (
                      <span className="ml-2 text-xs font-normal text-myth-ink-faint border border-myth-border rounded px-1.5 py-0.5">
                        Defunct
                      </span>
                    )}
                    {faction.leaderCharacterId && (
                      <span className="ml-2 text-xs font-normal text-myth-accent border border-myth-accent/30 rounded px-1.5 py-0.5">
                        Player-led
                      </span>
                    )}
                    {faction.isDiscovered === false && (
                      <span className="ml-2 text-xs font-normal text-myth-ink-faint border border-myth-border rounded px-1.5 py-0.5">
                        Hidden
                      </span>
                    )}
                  </h3>
                  <p className="text-sm text-myth-ink-muted">{faction.currentPlan}</p>
                  <p className="text-xs text-myth-ink-faint">
                    Threat: {faction.threatLevel}/5 | Resources: {faction.resources}/100
                  </p>
                  <p className="text-xs text-myth-ink-faint">
                    {(faction.goal || 'CONSOLIDATE').replace('_', ' ')} · {FACTION_ARCHETYPES.find(a => a.value === faction.archetype)?.label || 'Generic'}
                    {faction.leaderCharacterId && ` · Led by ${characters.find(c => c.id === faction.leaderCharacterId)?.name || 'a player'}`}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => handlePreviewFactionReasoning(faction.id)}
                    disabled={factionReasoningLoading[faction.id]}
                  >
                    {factionReasoningLoading[faction.id] ? 'Thinking…' : 'Why?'}
                  </Button>
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => setEditingFaction(faction.id)}
                  >
                    Edit
                  </Button>
                </div>
              </div>
              {factionReasoning[faction.id] && (
                <div className="mt-3 rounded-md border border-myth-border bg-myth-surface-sunken p-3 text-sm">
                  <p className="font-medium text-myth-ink">
                    Next goal reassessment: {faction.goal} → {factionReasoning[faction.id].goalReasoning.goal}
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-myth-ink-muted space-y-0.5">
                    {factionReasoning[faction.id].goalReasoning.reasoning.map((line: string, i: number) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                  {factionReasoning[faction.id].wars.map((war: any) => (
                    <div key={war.warId} className="mt-2 border-t border-myth-border pt-2">
                      <p className="font-medium text-myth-ink">
                        War: {war.name} ({war.currentMomentum} → {war.projectedMomentum} momentum)
                      </p>
                      <ul className="mt-1 list-disc pl-5 text-myth-ink-muted space-y-0.5">
                        {war.reasoning.map((line: string, i: number) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <WhatIfControls
                    fields={FACTION_WHAT_IF_FIELDS}
                    actual={factionReasoning[faction.id].whatIf?.actual ?? {}}
                    overridden={factionReasoning[faction.id].whatIf?.overridden}
                    rejected={factionReasoning[faction.id].whatIf?.rejected}
                    busy={factionReasoningLoading[faction.id]}
                    onApply={(o) => handlePreviewFactionReasoning(faction.id, o)}
                    onReset={() => handlePreviewFactionReasoning(faction.id)}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
