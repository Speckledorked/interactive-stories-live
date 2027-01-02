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
import type { Location } from './types'
import type { CampaignAdmin } from './useCampaignAdmin'
import { whatIfQuery } from './whatIfQuery'

const LOCATION_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'conditionScore', label: 'Condition', min: 0, max: 100 },
]

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useLocations(admin: CampaignAdmin) {
  const { campaignId, setSaving, setError, fetchData } = admin
  // #126: same pattern, extended to locations and clocks — the two other
  // entity types with a real decide/explain function but no admin preview
  // yet. Wars are handled differently (see warsReasoning below): momentum
  // is cheap to compute for every active war at once, so the new Wars tab
  // fetches and shows all of them up front rather than per-entity clicks.
  const [locationReasoning, setLocationReasoning] = useState<Record<string, any>>({})
  const [locationReasoningLoading, setLocationReasoningLoading] = useState<Record<string, boolean>>({})
  const [editingLocation, setEditingLocation] = useState<string | null>(null)
  const [creatingLocation, setCreatingLocation] = useState(false)
  const handlePreviewLocationReasoning = async (locationId: string, overrides: Record<string, number> = {}) => {
    setLocationReasoningLoading(prev => ({ ...prev, [locationId]: true }))
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/locations/${locationId}/reasoning${whatIfQuery(overrides)}`)
      if (response.ok) {
        const data = await response.json()
        setLocationReasoning(prev => ({ ...prev, [locationId]: data }))
      } else {
        setError('Failed to preview location reasoning')
      }
    } catch (err) {
      setError('Failed to preview location reasoning')
    } finally {
      setLocationReasoningLoading(prev => ({ ...prev, [locationId]: false }))
    }
  }
  const handleUpdateLocation = async (location: Location) => {
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/locations/${location.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(location),
      })

      if (!response.ok) throw new Error('Failed to update')

      setEditingLocation(null)
      await fetchData()
    } catch (err) {
      setError('Failed to update location')
    } finally {
      setSaving(false)
    }
  }
  const handleCreateLocation = async (locationData: Partial<Location>) => {
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/locations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(locationData),
      })

      if (!response.ok) throw new Error('Failed to create location')

      setCreatingLocation(false)
      await fetchData()
    } catch (err) {
      setError('Failed to create location')
    } finally {
      setSaving(false)
    }
  }

  return { locationReasoning, locationReasoningLoading, editingLocation, setEditingLocation, creatingLocation, setCreatingLocation, handlePreviewLocationReasoning, handleUpdateLocation, handleCreateLocation }
}

export function LocationsSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useLocations> }) {
  const { factions, locations, setLocations, saving } = admin
  const { locationReasoning, locationReasoningLoading, editingLocation, setEditingLocation, creatingLocation, setCreatingLocation, handlePreviewLocationReasoning, handleUpdateLocation, handleCreateLocation } = section

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Locations"
        description="Places in the world — the environment tick ages each one on its own: an ongoing siege damages it, disputed rule strains it, and peacetime slowly recovers it. Click 'Why?' on any location to see that math for real."
      />
      <Button
        variant="primary"
        onClick={() => setCreatingLocation(true)}
      >
        + Create Location
      </Button>

      {creatingLocation && (
        <div className="rounded-lg border border-myth-border p-4 bg-myth-surface-sunken">
          <h3 className="font-semibold text-myth-ink mb-3">Create New Location</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const formData = new FormData(e.currentTarget)
              handleCreateLocation({
                name: formData.get('name') as string,
                description: formData.get('description') as string || undefined,
                locationType: formData.get('locationType') as string || undefined,
                ownerFactionId: (formData.get('ownerFactionId') as string) || undefined,
                gmNotes: formData.get('gmNotes') as string || undefined,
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
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Type</label>
                <Input
                  type="text"
                  name="locationType"
                  placeholder="town, dungeon, wilderness, inn..."
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-myth-ink-muted mb-1">Owner Faction</label>
                <Select
                  name="ownerFactionId"
                  defaultValue=""
                >
                  <option value="">None</option>
                  {factions.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </Select>
              </div>
            </div>
            <div className="flex items-center space-x-2">
              <Checkbox
                name="isDiscovered"
                id="location-isDiscovered"
                defaultChecked
              />
              <label htmlFor="location-isDiscovered" className="text-sm text-myth-ink-muted">
                Discovered by players — uncheck to place it on the map as hidden background lore until a scene actually reveals it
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
                onClick={() => setCreatingLocation(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      {locations.map((location) => (
        <div key={location.id} className="rounded-lg border border-myth-border p-4">
          {editingLocation === location.id ? (
            <div className="space-y-2">
              <Input
                value={location.name}
                onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, name: e.target.value } : l))}
              />
              <Textarea
                value={location.description || ''}
                onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, description: e.target.value } : l))}
                placeholder="Description"
                rows={2}
              />
              <div className="flex space-x-4">
                <div className="flex-1">
                  <label className="text-xs">Type</label>
                  <Input
                    type="text"
                    value={location.locationType || ''}
                    onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, locationType: e.target.value } : l))}
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs">Owner Faction</label>
                  <Select
                    value={location.ownerFactionId || ''}
                    onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, ownerFactionId: e.target.value || null } : l))}
                  >
                    <option value="">None</option>
                    {factions.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </Select>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox
                  checked={location.isDiscovered}
                  onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, isDiscovered: e.target.checked } : l))}
                />
                <label className="text-xs">Discovered by players</label>
              </div>
              <Textarea
                value={location.gmNotes || ''}
                onChange={(e) => setLocations(locations.map(l => l.id === location.id ? { ...l, gmNotes: e.target.value } : l))}
                placeholder="Host Notes"
                rows={2}
              />
              <div className="flex space-x-2">
                <Button
                  variant="primary" size="sm"
                  onClick={() => handleUpdateLocation(location)}
                  disabled={saving}
                >
                  Save
                </Button>
                <Button
                  variant="secondary" size="sm"
                  onClick={() => setEditingLocation(null)}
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
                    {location.name}
                    {location.isDiscovered === false && (
                      <span className="ml-2 text-xs font-normal text-myth-ink-faint border border-myth-border rounded px-1.5 py-0.5">
                        Hidden
                      </span>
                    )}
                  </h3>
                  <p className="text-sm text-myth-ink-muted">{location.description}</p>
                  <p className="text-xs text-myth-ink-faint">
                    {location.locationType || 'unknown'}
                    {location.ownerFactionId && ` · Controlled by ${factions.find(f => f.id === location.ownerFactionId)?.name || 'a faction'}`}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => handlePreviewLocationReasoning(location.id)}
                    disabled={locationReasoningLoading[location.id]}
                  >
                    {locationReasoningLoading[location.id] ? 'Thinking…' : 'Why?'}
                  </Button>
                  <Button
                    variant="secondary" size="sm"
                    onClick={() => setEditingLocation(location.id)}
                  >
                    Edit
                  </Button>
                </div>
              </div>
              {locationReasoning[location.id] && (
                <div className="mt-3 rounded-md border border-myth-border bg-myth-surface-sunken p-3 text-sm">
                  <p className="font-medium text-myth-ink">
                    Condition: {locationReasoning[location.id].currentConditionScore} → {locationReasoning[location.id].projectedConditionScore}
                    {' '}({locationReasoning[location.id].projectedTags.join(', ')})
                  </p>
                  {locationReasoning[location.id].reasoning.map((line: string, i: number) => (
                    <p key={i} className="mt-1 text-myth-ink-muted">{line}</p>
                  ))}
                  <WhatIfControls
                    fields={LOCATION_WHAT_IF_FIELDS}
                    actual={locationReasoning[location.id].whatIf?.actual ?? {}}
                    overridden={locationReasoning[location.id].whatIf?.overridden}
                    rejected={locationReasoning[location.id].whatIf?.rejected}
                    busy={locationReasoningLoading[location.id]}
                    onApply={(o) => handlePreviewLocationReasoning(location.id, o)}
                    onReset={() => handlePreviewLocationReasoning(location.id)}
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
