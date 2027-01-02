'use client'

import { type WhatIfField, WhatIfControls } from '@/components/admin/WhatIfControls'
import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { FieldHelp } from '@/components/ui/field-help'
import { Select } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import type { NPC } from './types'
import type { CampaignAdmin } from './useCampaignAdmin'
import { whatIfQuery } from './whatIfQuery'

const NPC_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'goalProgress', label: 'Goal progress', min: 0, max: 100 },
]

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useNpcs(admin: CampaignAdmin) {
  const { campaignId, setSaving, setError, fetchData } = admin
  const [npcReasoning, setNpcReasoning] = useState<Record<string, any>>({})
  const [npcReasoningLoading, setNpcReasoningLoading] = useState<Record<string, boolean>>({})
  const [editingNpc, setEditingNpc] = useState<string | null>(null)
  const [creatingNpc, setCreatingNpc] = useState(false)
  const handlePreviewNpcReasoning = async (npcId: string, overrides: Record<string, number> = {}) => {
    setNpcReasoningLoading(prev => ({ ...prev, [npcId]: true }))
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/npcs/${npcId}/reasoning${whatIfQuery(overrides)}`)
      if (response.ok) {
        const data = await response.json()
        setNpcReasoning(prev => ({ ...prev, [npcId]: data }))
      } else {
        setError('Failed to preview NPC reasoning')
      }
    } catch (err) {
      setError('Failed to preview NPC reasoning')
    } finally {
      setNpcReasoningLoading(prev => ({ ...prev, [npcId]: false }))
    }
  }
  const handleUpdateNPC = async (npc: NPC) => {
    setSaving(true)
    
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/npcs/${npc.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(npc),
      })

      if (!response.ok) throw new Error('Failed to update')
      
      setEditingNpc(null)
      await fetchData()
    } catch (err) {
      setError('Failed to update NPC')
    } finally {
      setSaving(false)
    }
  }
  const handleCreateNPC = async (npcData: Partial<NPC>) => {
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/npcs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(npcData),
      })

      if (!response.ok) throw new Error('Failed to create NPC')

      setCreatingNpc(false)
      await fetchData()
    } catch (err) {
      setError('Failed to create NPC')
    } finally {
      setSaving(false)
    }
  }

  return { npcReasoning, npcReasoningLoading, editingNpc, setEditingNpc, creatingNpc, setCreatingNpc, handlePreviewNpcReasoning, handleUpdateNPC, handleCreateNPC }
}

export function NpcsSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useNpcs> }) {
  const { npcs, setNpcs, factions, saving } = admin
  const { npcReasoning, npcReasoningLoading, editingNpc, setEditingNpc, creatingNpc, setCreatingNpc, handlePreviewNpcReasoning, handleUpdateNPC, handleCreateNPC } = section

  return (
    <div className="space-y-4">
      <SectionHeader
        title="NPCs"
        description="Non-player characters the world tick moves and grows on its own between scenes — goals, importance, and faction ties all shape what it does with them. Click 'Why?' on any NPC to see its actual next-tick decision, not a guess."
      />
      <Button
        variant="primary"
        onClick={() => setCreatingNpc(true)}
      >
        + Create NPC
      </Button>

      {creatingNpc && (
        <div className="rounded-lg border border-myth-border p-4 bg-myth-surface-sunken">
          <h3 className="font-semibold text-myth-ink mb-3">Create New NPC</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const formData = new FormData(e.currentTarget)
              handleCreateNPC({
                name: formData.get('name') as string,
                description: formData.get('description') as string || undefined,
                currentLocation: formData.get('currentLocation') as string || undefined,
                goals: formData.get('goals') as string || undefined,
                voice: formData.get('voice') as string || undefined,
                relationship: formData.get('relationship') as string || undefined,
                importance: parseInt(formData.get('importance') as string) || 1,
                gmNotes: formData.get('gmNotes') as string || undefined,
                factionId: (formData.get('factionId') as string) || undefined,
                factionRole: (formData.get('factionRole') as string) || undefined,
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
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Location</label>
                <Input
                  type="text"
                  name="currentLocation"
                />
              </div>
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <label className="block text-sm font-medium text-myth-ink-muted">Importance (1-5)</label>
                  <FieldHelp
                    what="How central this NPC is meant to be — higher importance NPCs are more likely to be woven into generated scenes and remembered by the simulation."
                    whoItAffects="How often MythOS reaches for this NPC when narrating and building context."
                    whenToUse="Mark your major recurring cast higher than one-off background characters."
                  />
                </div>
                <Input
                  type="number"
                  name="importance"
                  min="1"
                  max="5"
                  defaultValue="1"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Goals</label>
              <Textarea
                name="goals"
                rows={2}
              />
            </div>
            <Textarea
              label="How they speak (left blank, they find their voice in play)"
              name="voice"
              maxLength={240}
              rows={2}
            />
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">Relationship to Party</label>
              <Input
                type="text"
                name="relationship"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Faction</label>
                <Select
                  name="factionId"
                  defaultValue=""
                >
                  <option value="">None</option>
                  {factions.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Role</label>
                <Select
                  name="factionRole"
                  defaultValue="MEMBER"
                >
                  <option value="MEMBER">Member</option>
                  <option value="LEADER">Leader</option>
                </Select>
              </div>
            </div>
            <div className="flex items-center space-x-2">
              <Checkbox
                name="isDiscovered"
                id="npc-isDiscovered"
                defaultChecked
              />
              <label htmlFor="npc-isDiscovered" className="text-sm text-myth-ink-muted">
                Discovered by players — uncheck to build them in as hidden background lore until a scene actually reveals them
              </label>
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
                onClick={() => setCreatingNpc(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      {npcs.map((npc) => (
        <div key={npc.id} className="rounded-lg border border-myth-border p-4">
          {editingNpc === npc.id ? (
            <div className="space-y-2">
              <Input
                value={npc.name}
                onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, name: e.target.value } : n))}
              />
              <Textarea
                value={npc.description || ''}
                onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, description: e.target.value } : n))}
                rows={2}
              />
              <Textarea
                label="How they speak"
                value={npc.voice || ''}
                onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, voice: e.target.value } : n))}
                maxLength={240}
                rows={2}
              />
              <Input
                wrapperClassName="w-32"
                type="number"
                min="1"
                max="5"
                value={npc.importance}
                onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, importance: parseInt(e.target.value) } : n))}
              />
              <div className="flex space-x-4">
                <div>
                  <label className="text-xs">Faction</label>
                  <Select
                    value={npc.factionId || ''}
                    onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, factionId: e.target.value || null } : n))}
                  >
                    <option value="">None</option>
                    {factions.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="text-xs">Role</label>
                  <Select
                    value={npc.factionRole || 'MEMBER'}
                    onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, factionRole: e.target.value } : n))}
                    disabled={!npc.factionId}
                  >
                    <option value="MEMBER">Member</option>
                    <option value="LEADER">Leader</option>
                  </Select>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox
                  checked={npc.isDiscovered}
                  onChange={(e) => setNpcs(npcs.map(n => n.id === npc.id ? { ...n, isDiscovered: e.target.checked } : n))}
                />
                <label className="text-xs">Discovered by players</label>
              </div>
              <div className="flex space-x-2">
                <Button
                  variant="primary" size="sm"
                  onClick={() => handleUpdateNPC(npc)}
                  disabled={saving}
                >
                  Save
                </Button>
                <Button
                  variant="secondary" size="sm"
                  onClick={() => setEditingNpc(null)}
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
                    {npc.name}
                    {npc.isDiscovered === false && (
                      <span className="ml-2 text-xs font-normal text-myth-ink-faint border border-myth-border rounded px-1.5 py-0.5">
                        Hidden
                      </span>
                    )}
                  </h3>
                  <p className="text-sm text-myth-ink-muted">{npc.description}</p>
                  {npc.voice && <p className="text-xs italic text-myth-ink-muted">Speaks: {npc.voice}</p>}
                  <p className="text-xs text-myth-ink-faint">Importance: {npc.importance}/5</p>
                  {npc.factionId && (
                    <p className="text-xs text-myth-ink-faint">
                      {npc.factionRole === 'LEADER' ? 'Leads' : 'Member of'} {factions.find(f => f.id === npc.factionId)?.name || 'an unknown faction'}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => handlePreviewNpcReasoning(npc.id)}
                    disabled={npcReasoningLoading[npc.id]}
                  >
                    {npcReasoningLoading[npc.id] ? 'Thinking…' : 'Why?'}
                  </Button>
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => setEditingNpc(npc.id)}
                  >
                    Edit
                  </Button>
                </div>
              </div>
              {npcReasoning[npc.id] && (
                <div className="mt-3 rounded-md border border-myth-border bg-myth-surface-sunken p-3 text-sm">
                  <p className="font-medium text-myth-ink">Next tick: {npcReasoning[npc.id].decision.currentPlan}</p>
                  <p className="mt-1 text-myth-ink-muted">
                    Phase: {npcReasoning[npc.id].decision.phase} ({npcReasoning[npc.id].decision.timeOfDay})
                    {npcReasoning[npc.id].decision.nextLocation && ` · Moving to ${npcReasoning[npc.id].decision.nextLocation}`}
                  </p>
                  <p className="mt-1 text-myth-ink-muted">
                    Goal progress: {npcReasoning[npc.id].decision.newGoalProgress}/100
                    {npcReasoning[npc.id].decision.goalCompleted && ' — completes this tick'}
                  </p>
                  <WhatIfControls
                    fields={NPC_WHAT_IF_FIELDS}
                    actual={npcReasoning[npc.id].whatIf?.actual ?? {}}
                    overridden={npcReasoning[npc.id].whatIf?.overridden}
                    rejected={npcReasoning[npc.id].whatIf?.rejected}
                    busy={npcReasoningLoading[npc.id]}
                    onApply={(o) => handlePreviewNpcReasoning(npc.id, o)}
                    onReset={() => handlePreviewNpcReasoning(npc.id)}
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
