'use client'

import { authenticatedFetch } from '@/lib/clientAuth'
import type { SetupChecklistItem } from '@/components/admin/SetupChecklist'
import { AdminOverviewPanel } from '@/components/admin/AdminOverviewPanel'
import type { CampaignAdmin } from './useCampaignAdmin'

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useOverview(admin: CampaignAdmin) {
  const { campaignId, campaign, npcs, factions, locations, invites, setSaving, setError, safetyLoaded } = admin
  const handleSaveCampaignInfo = async () => {
    if (!campaign) return
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: campaign.title,
          description: campaign.description,
          universe: campaign.universe,
        }),
      })

      if (!response.ok) throw new Error('Failed to save')

      setError('')
      alert('Campaign information saved successfully!')
    } catch (err) {
      setError('Failed to save campaign information')
    } finally {
      setSaving(false)
    }
  }
  const checklistItems: SetupChecklistItem[] = [
    {
      label: 'Write an opening scene',
      done: (campaign?.scenes?.length ?? 0) > 0,
      href: `/campaigns/${campaignId}/story`,
      required: true,
    },
    {
      label: 'Invite players',
      done: invites.length > 0,
      href: `/campaigns/${campaignId}/admin?tab=invites`,
      badge: 'recommended',
    },
    {
      label: 'Review Safety settings',
      done: safetyLoaded,
      href: `/campaigns/${campaignId}/admin?tab=safety`,
      badge: 'recommended',
    },
    {
      label: 'Import lore',
      done: npcs.length > 0 || factions.length > 0 || locations.length > 0,
      href: `/campaigns/${campaignId}/admin?tab=lore`,
      badge: 'optional',
    },
    {
      label: 'Configure narration style',
      done: Boolean(campaign?.aiSystemPrompt?.trim()),
      href: `/campaigns/${campaignId}/admin?tab=ai`,
      badge: 'optional',
    },
  ]

  return { handleSaveCampaignInfo, checklistItems }
}

export function OverviewSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useOverview> }) {
  const { campaignId, campaign, setCampaign, npcs, factions, clocks, saving } = admin
  const { handleSaveCampaignInfo, checklistItems } = section
  if (!campaign) return null

  return (
    <AdminOverviewPanel
      campaignId={campaignId}
      campaign={campaign}
      onCampaignChange={(next) => setCampaign({ ...campaign, ...next })}
      onSaveCampaignInfo={handleSaveCampaignInfo}
      saving={saving}
      checklistItems={checklistItems}
      npcs={npcs.map(npc => ({
        id: npc.id,
        name: npc.name,
        role: npc.description || '',
        status: npc.isAlive ? 'alive' : 'dead',
        relationship: npc.relationship || undefined,
        lastSeen: npc.currentLocation
      }))}
      factions={factions.map(faction => ({
        id: faction.id,
        name: faction.name,
        influence: faction.influence,
        relationship: faction.threatLevel >= 4 ? 'hostile' : faction.threatLevel >= 3 ? 'neutral' : 'allied',
        description: faction.description
      }))}
      clocks={clocks.map(clock => ({
        id: clock.id,
        name: clock.name,
        current: clock.currentTicks,
        max: clock.maxTicks
      }))}
      worldNotes={campaign?.initialWorldSeed ? [campaign.initialWorldSeed] : []}
    />
  )
}
