// src/app/campaigns/[id]/admin/page.tsx
'use client'

import { useSearchParams } from 'next/navigation'
import { type AdminTabKey, AdminNav } from '@/components/admin/AdminNav'
import { useEffect, useState } from 'react'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { HEADER_OFFSET } from '@/components/tavern/headerOffset'
import AILoadingState from '@/components/scene/AILoadingState'
import { IntegrityPanel } from '@/components/admin/IntegrityPanel'
import LoreManagerPanel from '@/components/admin/LoreManagerPanel'
import { TavernNav } from '@/components/tavern/TavernNav'
import { OverviewSection, useOverview } from '@/components/admin/sections/OverviewSection'
import { NarrationSection, useNarration } from '@/components/admin/sections/NarrationSection'
import { NpcsSection, useNpcs } from '@/components/admin/sections/NpcsSection'
import { FactionsSection, useFactions } from '@/components/admin/sections/FactionsSection'
import { WarsSection, useWars } from '@/components/admin/sections/WarsSection'
import { LocationsSection, useLocations } from '@/components/admin/sections/LocationsSection'
import { ClocksSection, useClocks } from '@/components/admin/sections/ClocksSection'
import { MapSection } from '@/components/admin/sections/MapSection'
import { DataSection, useData } from '@/components/admin/sections/DataSection'
import { InvitesSection, useInvites } from '@/components/admin/sections/InvitesSection'
import { MembersSection, useMembers } from '@/components/admin/sections/MembersSection'
import { SafetySection, useSafety } from '@/components/admin/sections/SafetySection'
import { useCampaignAdmin } from '@/components/admin/sections/useCampaignAdmin'

export default function AdminPage() {
  const searchParams = useSearchParams()

  // Read tab from URL parameter, default to 'overview'. A couple of old
  // tab keys (from before the admin nav regroup) are remapped so stale
  // bookmarks/links still land somewhere sensible.
  const legacyTabMap: Record<string, AdminTabKey> = { dashboard: 'overview', settings: 'data', debug: 'data' }
  const rawTab = searchParams?.get('tab') || 'overview'
  const initialTab = (legacyTabMap[rawTab] || (rawTab as AdminTabKey)) ?? 'overview'
  const [activeTab, setActiveTab] = useState<AdminTabKey>(initialTab)
  const admin = useCampaignAdmin()
  const { campaignId, campaign, loading, error } = admin
  const overview = useOverview(admin)
  const ai = useNarration(admin)
  const npcs = useNpcs(admin)
  const factions = useFactions(admin)
  const wars = useWars(admin)
  const locations = useLocations(admin)
  const clocks = useClocks(admin)
  const data = useData(admin)
  const invites = useInvites(admin)
  const members = useMembers(admin)
  const safety = useSafety(admin)

  useEffect(() => {
    if (activeTab === 'data') data.open()
    if (activeTab === 'safety') safety.open()
    if (activeTab === 'wars') wars.open()
  }, [activeTab])

  if (loading) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Admin" campaignId={campaignId} isAdmin />
        <main className={`max-w-7xl mx-auto px-4 ${HEADER_OFFSET} pb-16 flex items-center justify-center`}>
          <AILoadingState />
        </main>
      </TavernPage>
    )
  }

  return (
    <TavernPage>
      <TavernHeader backHref={`/campaigns/${campaignId}`} title="Campaign Admin" campaignId={campaignId} isAdmin />

      <main className={`max-w-7xl mx-auto px-4 ${HEADER_OFFSET} pb-28`}>
        {error && (
          <div className="mb-4 rounded-md border border-myth-danger/30 bg-myth-danger/10 p-4 text-myth-danger">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-8 md:flex-row">
          <AdminNav activeKey={activeTab} onSelect={setActiveTab} />

          <div className="min-w-0 flex-1">
            {/* Overview Tab */}
            {activeTab === 'overview' && <OverviewSection admin={admin} section={overview} />}

            {/* AI Settings Tab */}
            {activeTab === 'ai' && <NarrationSection admin={admin} section={ai} />}

            {/* NPCs Tab */}
            {activeTab === 'npcs' && <NpcsSection admin={admin} section={npcs} />}

            {/* Factions Tab */}
            {activeTab === 'factions' && <FactionsSection admin={admin} section={factions} />}

            {/* Wars Tab — #126: campaign-wide momentum reasoning. Unlike
                Locations/Clocks this isn't a per-entity click: war momentum
                is cheap to compute for every ESCALATING war at once, so the
                one list call already returns the full reasoning trace and
                every card shows it immediately, no button needed. */}
            {activeTab === 'wars' && <WarsSection admin={admin} section={wars} />}

            {/* Locations Tab */}
            {activeTab === 'locations' && <LocationsSection admin={admin} section={locations} />}

            {/* Clocks Tab */}
            {activeTab === 'clocks' && <ClocksSection admin={admin} section={clocks} />}

            {/* World Integrity Tab */}
            {activeTab === 'integrity' && (
              <IntegrityPanel campaignId={campaignId} worldMeta={campaign?.worldMeta ?? null} />
            )}

            {/* Lore Tab */}
            {activeTab === 'lore' && (
              <LoreManagerPanel campaignId={campaignId} />
            )}

            {/* Map Tab — faction relationships (rival/ally) + territory */}
            {activeTab === 'map' && <MapSection admin={admin} />}

            {/* Data & Advanced Tab — Export & Backup, Debug (tick preview +
                tick log; collapsed behind a disclosure), and Danger Zone. */}
            {activeTab === 'data' && <DataSection admin={admin} section={data} />}

            {/* Invites Tab */}
            {activeTab === 'invites' && <InvitesSection admin={admin} section={invites} />}

            {/* Members Tab */}
            {activeTab === 'members' && <MembersSection admin={admin} section={members} />}

            {/* Safety & Publishing Tab */}
            {activeTab === 'safety' && <SafetySection admin={admin} section={safety} />}

          </div>
        </div>
      </main>

      <TavernNav campaignId={campaignId} />
    </TavernPage>
  )
}
