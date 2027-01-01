// src/app/campaigns/[id]/admin/page.tsx
'use client'

import { TIME_SCALE_OPTIONS, timeScaleLabel } from '@/lib/game/timeScale'
import { PLAY_STYLE_LIST, playStyleFor } from '@/lib/game/playStyles'
import { useEffect, useState } from 'react'
import type { HealthBand } from '@/lib/game/campaignHealthBands'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import { authenticatedFetch, setLastCampaignId } from '@/lib/clientAuth'
import WorldStateDashboard from '@/components/admin/WorldStateDashboard'
import ClockProgress from '@/components/clock/ClockProgress'
import AILoadingState from '@/components/scene/AILoadingState'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import LoreManagerPanel from '@/components/admin/LoreManagerPanel'
import { AdminNav, type AdminTabKey } from '@/components/admin/AdminNav'
import { AdminOverviewPanel } from '@/components/admin/AdminOverviewPanel'
import { DataAdvancedPanel } from '@/components/admin/DataAdvancedPanel'
import { PublicChroniclePanel } from '@/components/admin/PublicChroniclePanel'
import { IntegrityPanel } from '@/components/admin/IntegrityPanel'
import type { SetupChecklistItem } from '@/components/admin/SetupChecklist'
import { FieldHelp } from '@/components/ui/field-help'
import { SectionHeader } from '@/components/ui/section-header'
import { SettingDisclosure } from '@/components/admin/SettingDisclosure'
import {
  gmInstructionsSummary,
  worldSeedSummary,
  moderationSummary,
  playStyleSummary,
  openingQuestSummary,
  simulationSummary,
  hasPaidGenerators,
} from '@/lib/admin/settingSummaries'
import { parseCorruptionTheme } from '@/lib/game/corruption'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { HEADER_OFFSET } from '@/components/tavern/headerOffset'
import { WhatIfControls, type WhatIfField } from '@/components/admin/WhatIfControls'

// #427: which inputs each preview lets an admin perturb. Mirrors the
// WhatIfSpec each route declares — a field the route doesn't open would
// render a control that silently changes nothing.
const FACTION_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'resources', label: 'Resources', min: 0, max: 100 },
  { key: 'stability', label: 'Stability', min: 0, max: 100 },
  { key: 'military', label: 'Military', min: 0, max: 100 },
]
const LOCATION_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'conditionScore', label: 'Condition', min: 0, max: 100 },
]
const CLOCK_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'tension', label: 'Tension', min: 0, max: 100 },
  { key: 'currentTicks', label: 'Ticks', min: 0, max: 100 },
]
const WAR_WHAT_IF_FIELDS: WhatIfField[] = [
  // -100..100 matches the War_momentum_range DB CHECK, not the 0..100 stat
  // band — half the legal values are negative.
  { key: 'momentum', label: 'Momentum', min: -100, max: 100 },
  { key: 'attackerMilitaryTotal', label: 'Attacker military', min: 0, max: 10000 },
  { key: 'defenderMilitaryTotal', label: 'Defender military', min: 0, max: 10000 },
]
const NPC_WHAT_IF_FIELDS: WhatIfField[] = [
  { key: 'goalProgress', label: 'Goal progress', min: 0, max: 100 },
]

/** Turn an override map into the query string the reasoning routes read. */
function whatIfQuery(overrides: Record<string, number>): string {
  const entries = Object.entries(overrides)
  if (entries.length === 0) return ''
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
}

interface Campaign {
  id: string
  title: string
  description: string | null
  universe: string | null
  aiSystemPrompt: string
  initialWorldSeed: string
  contentModerationLevel: string
  playStyle?: string
  openingQuest?: boolean
  corruptionTheme?: unknown
  scenes?: unknown[]
  worldMeta?: {
    currentTurnNumber: number
    currentInGameDate: string | null
    hoursSinceWorldTurn: number
    worldTurnHours: number | null
    lastRealTimeTickAt: string | null
  } | null
}

interface NPC {
  id: string
  name: string
  description: string
  currentLocation: string
  goals: string
  voice: string | null
  relationship: string
  isAlive: boolean
  importance: number
  gmNotes: string
  factionId: string | null
  factionRole: string | null
  isDiscovered: boolean
}

interface Faction {
  id: string
  name: string
  description: string
  goals: string
  goal: string
  archetype: string
  resources: number
  influence: number
  currentPlan: string
  threatLevel: number
  gmNotes: string
  isActive: boolean
  leaderCharacterId: string | null
  isDiscovered: boolean
  relationships?: Record<string, { type: 'RIVAL' | 'ALLY'; since: number }> | null
}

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

interface Location {
  id: string
  name: string
  description: string | null
  locationType: string | null
  gmNotes: string | null
  ownerFactionId: string | null
  isDiscovered: boolean
}

interface Clock {
  id: string
  name: string
  description: string | null
  currentTicks: number
  maxTicks: number
  category: string | null
  isHidden: boolean
  consequence: string | null
  gmNotes: string | null
}

interface Member {
  id: string
  role: 'ADMIN' | 'PLAYER'
  joinedAt: string
  user: {
    id: string
    name: string | null
    email: string
    createdAt: string
  }
  _count: {
    characters: number
  }
}

// Colour comes from the engine's band, never from thresholds re-invented
// here. campaignHealthBands.ts is dependency-free precisely so a client
// component can share the rule without pulling Prisma into the bundle.
const HEALTH_BAND_COLORS: Record<HealthBand, string> = {
  good: 'text-myth-good',
  fair: 'text-myth-warn',
  'needs-intervention': 'text-myth-danger',
}

export default function AdminPage() {
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const campaignId = params.id as string

  // Read tab from URL parameter, default to 'overview'. A couple of old
  // tab keys (from before the admin nav regroup) are remapped so stale
  // bookmarks/links still land somewhere sensible.
  const legacyTabMap: Record<string, AdminTabKey> = { dashboard: 'overview', settings: 'data', debug: 'data' }
  const rawTab = searchParams?.get('tab') || 'overview'
  const initialTab = (legacyTabMap[rawTab] || (rawTab as AdminTabKey)) ?? 'overview'

  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<AdminTabKey>(initialTab)
  const [campaign, setCampaign] = useState<Campaign | null>(null)
  const [npcs, setNpcs] = useState<NPC[]>([])
  const [factions, setFactions] = useState<Faction[]>([])
  const [locations, setLocations] = useState<Location[]>([])
  const [characters, setCharacters] = useState<{ id: string; name: string }[]>([])
  const [clocks, setClocks] = useState<Clock[]>([])
  const [invites, setInvites] = useState<any[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [simulationSettings, setSimulationSettings] = useState<{
    factionCap: number | null
    npcCap: number | null
    worldTurnHours: number | null
    mapGenerationEnabled: boolean
    sceneImageGenerationEnabled: boolean
    defaultFactionCap: number
    defaultNpcCap: number
    timeScaleHoursPerRealHour: number | null
    defaultWorldTurnHours: number
  } | null>(null)
  const [worldEvents, setWorldEvents] = useState<any[]>([])
  // #57: CampaignHealthMonitor already computed and persisted this every 5
  // scenes and only ever console.warn'd it. This is the read side.
  const [health, setHealth] = useState<{
    assessed: boolean
    score: number | null
    lastCheckedAt: string | null
    issues: string[]
    recommendations: string[]
    // Computed server-side from the engine's own thresholds. This panel
    // used to colour the score with numbers it invented locally (>= 70,
    // >= 40), which could show amber on a campaign the engine considered
    // to need intervention.
    needsIntervention?: boolean
    band?: HealthBand
  } | null>(null)
  const [worldEventsTurn, setWorldEventsTurn] = useState<number | null>(null)
  const [worldEventsLoading, setWorldEventsLoading] = useState(false)
  // #289: StateMutation/LoreCitation/AIValidationFailure had real writers
  // and no reader — same lazy-load-on-tab pattern as worldEvents above.
  const [auditLog, setAuditLog] = useState<{
    stateMutations: any[]
    loreCitations: any[]
    validationFailures: any[]
  } | null>(null)
  const [auditLogLoading, setAuditLogLoading] = useState(false)
  const [auditLogSceneId, setAuditLogSceneId] = useState('')
  const [tickPreview, setTickPreview] = useState<any[] | null>(null)
  const [tickPreviewLoading, setTickPreviewLoading] = useState(false)
  // #94: per-entity "show your reasoning" previews for the faction/NPC
  // tabs, extending the tick dry-run preview's pattern below CRUD level —
  // keyed by entity id so multiple cards can each show their own result.
  const [factionReasoning, setFactionReasoning] = useState<Record<string, any>>({})
  const [factionReasoningLoading, setFactionReasoningLoading] = useState<Record<string, boolean>>({})
  const [npcReasoning, setNpcReasoning] = useState<Record<string, any>>({})
  const [npcReasoningLoading, setNpcReasoningLoading] = useState<Record<string, boolean>>({})
  // #126: same pattern, extended to locations and clocks — the two other
  // entity types with a real decide/explain function but no admin preview
  // yet. Wars are handled differently (see warsReasoning below): momentum
  // is cheap to compute for every active war at once, so the new Wars tab
  // fetches and shows all of them up front rather than per-entity clicks.
  const [locationReasoning, setLocationReasoning] = useState<Record<string, any>>({})
  const [locationReasoningLoading, setLocationReasoningLoading] = useState<Record<string, boolean>>({})
  const [clockReasoning, setClockReasoning] = useState<Record<string, any>>({})
  const [clockReasoningLoading, setClockReasoningLoading] = useState<Record<string, boolean>>({})
  const [warsReasoning, setWarsReasoning] = useState<any[] | null>(null)
  const [warsReasoningLoading, setWarsReasoningLoading] = useState(false)
  const [editingNpc, setEditingNpc] = useState<string | null>(null)
  const [editingFaction, setEditingFaction] = useState<string | null>(null)
  const [editingLocation, setEditingLocation] = useState<string | null>(null)
  const [editingClock, setEditingClock] = useState<string | null>(null)
  const [creatingNpc, setCreatingNpc] = useState(false)
  const [creatingFaction, setCreatingFaction] = useState(false)
  const [creatingLocation, setCreatingLocation] = useState(false)
  const [creatingClock, setCreatingClock] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reports, setReports] = useState<any[]>([])
  const [reportsLoading, setReportsLoading] = useState(false)
  const [bans, setBans] = useState<any[]>([])
  const [xcardHistory, setXcardHistory] = useState<any[]>([])
  const [safetyLoaded, setSafetyLoaded] = useState(false)
  const [safetySettings, setSafetySettings] = useState<{
    xCardEnabled: boolean
    anonymousXCard: boolean
    pauseOnXCard: boolean
    xCardNotifyGMOnly: boolean
    lines: string[]
    veils: string[]
  } | null>(null)
  const [linesText, setLinesText] = useState('')
  const [veilsText, setVeilsText] = useState('')
  const [savingSafetySettings, setSavingSafetySettings] = useState(false)

  useEffect(() => {
    fetchData()
  }, [])

  useEffect(() => {
    if (activeTab === 'data' && worldEvents.length === 0 && !worldEventsLoading) {
      fetchWorldEvents(worldEventsTurn)
    }
    if (activeTab === 'data' && auditLog === null && !auditLogLoading) {
      fetchAuditLog(auditLogSceneId)
    }
    if (activeTab === 'safety' && !safetyLoaded && !reportsLoading) {
      fetchSafetyData()
    }
    if (activeTab === 'safety' && chronicleShare === null && !chronicleShareLoading) {
      fetchChronicleShare()
    }
    if (activeTab === 'wars' && warsReasoning === null && !warsReasoningLoading) {
      fetchWarsReasoning()
    }
  }, [activeTab])

  const [chronicleShare, setChronicleShare] = useState<{ enabled: boolean; token: string | null } | null>(null)
  const [chronicleShareLoading, setChronicleShareLoading] = useState(false)

  const fetchChronicleShare = async () => {
    setChronicleShareLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/chronicle-share`)
      if (response.ok) setChronicleShare(await response.json())
    } catch (err) {
      setError('Failed to load chronicle share state')
    } finally {
      setChronicleShareLoading(false)
    }
  }

  const handleEnableChronicleShare = async () => {
    setChronicleShareLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/chronicle-share`, { method: 'POST' })
      if (response.ok) setChronicleShare(await response.json())
    } catch (err) {
      setError('Failed to enable chronicle share')
    } finally {
      setChronicleShareLoading(false)
    }
  }

  const handleDisableChronicleShare = async () => {
    if (!confirm('Disable the public chronicle link? The current link will stop working immediately.')) return
    setChronicleShareLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/chronicle-share`, { method: 'DELETE' })
      if (response.ok) setChronicleShare(await response.json())
    } catch (err) {
      setError('Failed to disable chronicle share')
    } finally {
      setChronicleShareLoading(false)
    }
  }

  const fetchSafetyData = async () => {
    setReportsLoading(true)
    try {
      const [reportsRes, bansRes, xcardRes, settingsRes] = await Promise.all([
        authenticatedFetch(`/api/campaigns/${campaignId}/reports`),
        authenticatedFetch(`/api/campaigns/${campaignId}/bans`),
        authenticatedFetch(`/api/campaigns/${campaignId}/xcard`),
        authenticatedFetch(`/api/campaigns/${campaignId}/safety-settings`),
      ])
      if (reportsRes.ok) setReports((await reportsRes.json()).reports || [])
      if (bansRes.ok) setBans((await bansRes.json()).bans || [])
      if (xcardRes.ok) setXcardHistory(await xcardRes.json() || [])
      if (settingsRes.ok) {
        const settings = await settingsRes.json()
        setSafetySettings(settings)
        setLinesText((settings.lines || []).join('\n'))
        setVeilsText((settings.veils || []).join('\n'))
      }
      setSafetyLoaded(true)
    } catch (err) {
      setError('Failed to load safety data')
    } finally {
      setReportsLoading(false)
    }
  }

  const handleSaveSafetySettings = async () => {
    if (!safetySettings) return
    setSavingSafetySettings(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/safety-settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...safetySettings,
          lines: linesText.split('\n').map(l => l.trim()).filter(Boolean),
          veils: veilsText.split('\n').map(v => v.trim()).filter(Boolean),
        }),
      })
      if (!response.ok) throw new Error('Failed to save safety settings')
      const settings = await response.json()
      setSafetySettings(settings)
      setLinesText((settings.lines || []).join('\n'))
      setVeilsText((settings.veils || []).join('\n'))
    } catch (err) {
      setError('Failed to save safety settings')
    } finally {
      setSavingSafetySettings(false)
    }
  }

  const handleResolveReport = async (reportId: string, actionTaken?: string) => {
    const resolution = prompt('Resolution note for this report:')
    if (resolution === null) return
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/reports/${reportId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resolve', resolution, actionTaken }),
      })
      if (!response.ok) throw new Error('Failed to resolve report')
      setSafetyLoaded(false)
      await fetchSafetyData()
    } catch (err) {
      setError('Failed to resolve report')
    } finally {
      setSaving(false)
    }
  }

  const handleDismissReport = async (reportId: string) => {
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/reports/${reportId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dismiss', resolution: 'Dismissed — no action needed' }),
      })
      if (!response.ok) throw new Error('Failed to dismiss report')
      setSafetyLoaded(false)
      await fetchSafetyData()
    } catch (err) {
      setError('Failed to dismiss report')
    } finally {
      setSaving(false)
    }
  }

  const handleBanMember = async (userId: string) => {
    const reason = prompt('Reason for banning this member (they will be removed and unable to rejoin):')
    if (!reason || !reason.trim()) return
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/members/${userId}/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, isPermanent: true }),
      })
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to ban member')
      }
      setSafetyLoaded(false)
      await fetchData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ban member')
    } finally {
      setSaving(false)
    }
  }

  const handleUnbanMember = async (userId: string) => {
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/members/${userId}/ban`, {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error('Failed to unban member')
      setSafetyLoaded(false)
      await fetchSafetyData()
    } catch (err) {
      setError('Failed to unban member')
    } finally {
      setSaving(false)
    }
  }

  const fetchData = async () => {
    try {
      // Fetch campaign data
      const campResponse = await authenticatedFetch(`/api/campaigns/${campaignId}`)
      if (!campResponse.ok) {
        router.push(`/campaigns/${campaignId}`)
        return
      }
      const campData = await campResponse.json()

      // Check if user is an admin
      if (campData.userRole !== 'ADMIN') {
        router.push(`/campaigns/${campaignId}`)
        return
      }

      setCampaign(campData.campaign)
      setLastCampaignId(campaignId)

      // Fetch NPCs
      const npcsResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/npcs`)
      if (npcsResponse.ok) {
        const npcsData = await npcsResponse.json()
        setNpcs(npcsData.npcs || [])
      }

      // Fetch Factions
      const factionsResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/factions`)
      if (factionsResponse.ok) {
        const factionsData = await factionsResponse.json()
        setFactions(factionsData.factions || [])
      }

      // Fetch Characters (for the faction leader picker)
      const charactersResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/characters`)
      if (charactersResponse.ok) {
        const charactersData = await charactersResponse.json()
        setCharacters(charactersData.characters || [])
      }

      // Fetch Locations
      const locationsResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/locations`)
      if (locationsResponse.ok) {
        const locationsData = await locationsResponse.json()
        setLocations(locationsData.locations || [])
      }

      // Fetch Clocks
      const clocksResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/clocks`)
      if (clocksResponse.ok) {
        const clocksData = await clocksResponse.json()
        setClocks(clocksData.clocks || [])
      }

      // Fetch simulation settings (tick caps)
      const simSettingsResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/settings/simulation`)
      if (simSettingsResponse.ok) {
        setSimulationSettings(await simSettingsResponse.json())
      }

      // Fetch Invites
      const invitesResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/invites`)
      if (invitesResponse.ok) {
        const invitesData = await invitesResponse.json()
        setInvites(invitesData.invites || [])
      }

      // Fetch Members
      const membersResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/members`)
      if (membersResponse.ok) {
        const membersData = await membersResponse.json()
        setMembers(membersData.members || [])
      }

      // Fetch campaign health (#57 — computed and persisted every 5 scenes,
      // but never surfaced until now)
      const healthResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/health`)
      if (healthResponse.ok) {
        setHealth(await healthResponse.json())
      }
    } catch (err) {
      setError('Failed to load admin data')
    } finally {
      setLoading(false)
    }
  }

  const handleSaveAISettings = async () => {
    if (!campaign) return
    setSaving(true)
    
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/settings/ai`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aiSystemPrompt: campaign.aiSystemPrompt,
          initialWorldSeed: campaign.initialWorldSeed,
          contentModerationLevel: campaign.contentModerationLevel,
          playStyle: campaign.playStyle,
          openingQuest: campaign.openingQuest,
        }),
      })

      if (!response.ok) throw new Error('Failed to save')
      
      setError('')
      alert('Settings saved successfully!')
    } catch (err) {
      setError('Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  const [generatingExtras, setGeneratingExtras] = useState(false)
  const handleGenerateWorldExtras = async () => {
    setGeneratingExtras(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-extras`, { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Generation failed')
      const parts = []
      if (data.archetypesCreated > 0) parts.push(`${data.archetypesCreated} origin archetypes created`)
      parts.push(
        data.corruptionThemeSet
          ? `corruption theme: "${data.corruptionThemeName}"`
          : data.corruptionThemeName === null
            ? 'no corruption theme — this universe has no power-at-a-cost concept (that\'s a valid outcome)'
            : 'corruption theme already existed'
      )
      parts.push(
        data.advancementTrackSet
          ? `advancement track: ${data.advancementTierCount} ranks`
          : data.advancementTrackOutcome === 'unusable'
            // NOT folded into the "no rank ladder" line below. That line
            // states a fact about the universe; this one says the question
            // never got a usable answer, and running it again may.
            ? 'advancement track FAILED — the generator returned nothing usable. This is not "no ranks", it is a failed call; try again'
            : data.advancementTierCount === null && data.advancementTrackOutcome === 'declined'
              ? 'no advancement track — this universe has no rank ladder (that\'s a valid outcome)'
              : 'advancement track already existed'
      )
      alert(`Done: ${parts.join('; ')}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate world extras')
    } finally {
      setGeneratingExtras(false)
    }
  }

  const handleSaveSimulationSettings = async () => {
    if (!simulationSettings) return
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/settings/simulation`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          factionCap: simulationSettings.factionCap,
          npcCap: simulationSettings.npcCap,
          worldTurnHours: simulationSettings.worldTurnHours,
          timeScaleHoursPerRealHour: simulationSettings.timeScaleHoursPerRealHour,
          mapGenerationEnabled: simulationSettings.mapGenerationEnabled,
          sceneImageGenerationEnabled: simulationSettings.sceneImageGenerationEnabled,
        }),
      })

      if (!response.ok) throw new Error('Failed to save')

      setError('')
      alert('Simulation settings saved successfully!')
    } catch (err) {
      setError('Failed to save simulation settings')
    } finally {
      setSaving(false)
    }
  }

  const fetchWorldEvents = async (turn?: number | null) => {
    setWorldEventsLoading(true)
    try {
      const qs = turn !== undefined && turn !== null ? `?turn=${turn}` : ''
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-events${qs}`)
      if (response.ok) {
        const data = await response.json()
        setWorldEvents(data.events || [])
      }
    } catch (err) {
      setError('Failed to load world events')
    } finally {
      setWorldEventsLoading(false)
    }
  }

  const fetchAuditLog = async (sceneId?: string) => {
    setAuditLogLoading(true)
    try {
      const qs = sceneId ? `?sceneId=${encodeURIComponent(sceneId)}` : ''
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/audit-log${qs}`)
      if (response.ok) {
        const data = await response.json()
        setAuditLog({
          stateMutations: data.stateMutations || [],
          loreCitations: data.loreCitations || [],
          validationFailures: data.validationFailures || [],
        })
      }
    } catch (err) {
      setError('Failed to load audit log')
    } finally {
      setAuditLogLoading(false)
    }
  }

  const handlePreviewTick = async () => {
    setTickPreviewLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-tick/preview`, {
        method: 'POST',
      })
      if (response.ok) {
        const data = await response.json()
        setTickPreview(data.changes || [])
      } else {
        setError('Failed to preview world tick')
      }
    } catch (err) {
      setError('Failed to preview world tick')
    } finally {
      setTickPreviewLoading(false)
    }
  }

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

  const handleCreateInvite = async () => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })

      if (!response.ok) throw new Error('Failed to create invite')

      const data = await response.json()
      alert(`Invite created! Share this link: ${data.joinUrl}`)
      await fetchData()
    } catch (err) {
      setError('Failed to create invite')
    }
  }

  const handleRemoveMember = async (userId: string) => {
    if (!confirm('Remove this member? Their character stays in the world, out of play, and is theirs again if they come back.')) {
      return
    }

    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/members/${userId}`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to remove member')
      }

      await fetchData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member')
    } finally {
      setSaving(false)
    }
  }

  const handleChangeRole = async (userId: string, newRole: 'ADMIN' | 'PLAYER') => {
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/members/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: newRole }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to change role')
      }

      await fetchData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change role')
    } finally {
      setSaving(false)
    }
  }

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

  const handleDeleteCampaign = async () => {
    setSaving(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}`, {
        method: 'DELETE',
      })

      if (!response.ok) throw new Error('Failed to delete campaign')

      router.push('/campaigns')
    } catch (err) {
      setError('Failed to delete campaign')
      setSaving(false)
    }
  }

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
            {activeTab === 'overview' && campaign && (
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
            )}

            {/* AI Settings Tab */}
            {activeTab === 'ai' && campaign && (
              <div className="space-y-4">
                <SectionHeader
                  title="Narration & Rules"
                  description="Campaign-wide settings that shape every scene MythOS narrates — the founding lore it generates from, the voice it holds to, how strictly player actions are moderated, and how fast the off-screen world moves. Each shows its current value; open one to change it."
                />
                <SettingDisclosure
                  title="Game Master Instructions"
                  summary={gmInstructionsSummary(campaign.aiSystemPrompt)}
                >
                  <div className="flex items-center gap-1.5">
                    <label className="block text-sm font-medium text-myth-ink-muted">
                      Game Master Instructions
                    </label>
                    <FieldHelp
                      what="Extra instructions layered into every scene MythOS narrates — tone, style, house rules, anything you want its voice to consistently honor."
                      whoItAffects="Every scene MythOS narrates for this campaign, for all players."
                      whenToUse="You want a consistent narrative voice or a standing rule MythOS should never break."
                    />
                  </div>
                  <Textarea
                    wrapperClassName="mt-1 w-full"
                    value={campaign.aiSystemPrompt}
                    onChange={(e) => setCampaign({ ...campaign, aiSystemPrompt: e.target.value })}
                    rows={10}
                  />
                </SettingDisclosure>

                <SettingDisclosure
                  title="Initial World Seed"
                  summary={worldSeedSummary(campaign.initialWorldSeed)}
                >
                  <div className="flex items-center gap-1.5">
                    <label className="block text-sm font-medium text-myth-ink-muted">
                      Initial World Seed
                    </label>
                    <FieldHelp
                      what="The founding lore text the world was generated from. It seeds NPCs, factions, and locations at creation time (and again on a lore reseed) — it isn't re-read on every scene."
                      whoItAffects="Only what gets generated at creation or on a future reseed — not scenes already played."
                      whenToUse="Correcting or expanding the campaign's founding premise before generating more of the world."
                    />
                  </div>
                  <Textarea
                    wrapperClassName="mt-1 w-full"
                    value={campaign.initialWorldSeed}
                    onChange={(e) => setCampaign({ ...campaign, initialWorldSeed: e.target.value })}
                    rows={6}
                  />
                </SettingDisclosure>

                <SettingDisclosure title="Play Style" summary={playStyleSummary(campaign.playStyle)}>
                  <p className="text-xs text-myth-ink-faint mb-1">
                    Changes how actions turn out, starting with the next turn. Nothing that already
                    happened is affected.
                  </p>
                  <Select
                    aria-label="Play style"
                    wrapperClassName="mt-1 w-full"
                    value={playStyleFor(campaign.playStyle).key}
                    onChange={(e) => setCampaign({ ...campaign, playStyle: e.target.value })}
                  >
                    {PLAY_STYLE_LIST.map((style) => (
                      <option key={style.key} value={style.key}>{style.label}</option>
                    ))}
                  </Select>
                </SettingDisclosure>

                {!campaign.scenes?.length && (
                  <SettingDisclosure title="Opening Quest" summary={openingQuestSummary(campaign.openingQuest)}>
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-myth-ink-muted">
                      <Checkbox
                        checked={campaign.openingQuest !== false}
                        onChange={(e) => setCampaign({ ...campaign, openingQuest: e.target.checked })}
                      />
                      Open with a quest that shows new players around
                    </label>
                  </SettingDisclosure>
                )}

                <SettingDisclosure
                  title="Content Moderation"
                  summary={moderationSummary(campaign.contentModerationLevel)}
                >
                  <p className="text-xs text-myth-ink-faint mb-1">
                    Player actions are checked before reaching MythOS. Standard allows ordinary
                    combat and violence — expected content in this kind of game — while still
                    blocking genuinely severe content (sexual content involving minors, self-harm
                    instructions, credible threats). Strict blocks anything the moderation filter
                    flags, including plain violence.
                  </p>
                  <Select
                    wrapperClassName="mt-1 w-full"
                    value={campaign.contentModerationLevel}
                    onChange={(e) => setCampaign({ ...campaign, contentModerationLevel: e.target.value })}
                  >
                    <option value="standard">Standard (default — allows genre-typical violence)</option>
                    <option value="strict">Strict (blocks all flagged content, including violence)</option>
                  </Select>
                </SettingDisclosure>

                <Button
                  variant="primary"
                  onClick={handleSaveAISettings}
                  disabled={saving}
                >
                  {saving ? 'Saving...' : 'Save Settings'}
                </Button>

                <div className="mt-8 pt-6 border-t border-myth-border">
                  <h3 className="font-semibold text-myth-ink mb-1">Origin Archetypes & Corruption Theme</h3>
                  <p className="text-xs text-myth-ink-faint mb-3">
                    New campaigns generate these automatically. If this campaign predates that (or generation
                    failed), backfill them here: 4 ready-to-play archetype cards for character creation, and this
                    universe&apos;s power-at-a-cost corruption theme — if its fiction has one. Only fills what&apos;s
                    missing; never replaces existing cards or an existing theme.
                  </p>
                  {(() => {
                    const theme = parseCorruptionTheme(campaign.corruptionTheme)
                    return (
                      <div className="mb-3 flex items-center gap-2 text-xs">
                        <span className="font-mono uppercase tracking-wider text-myth-ink-faint">Corruption theme</span>
                        {theme ? (
                          <span className="rounded-full bg-myth-accent/10 px-2.5 py-0.5 font-medium text-myth-accent">
                            {theme.name}
                          </span>
                        ) : (
                          <span className="rounded-full bg-myth-surface-sunken px-2.5 py-0.5 text-myth-ink-faint">
                            Not part of this universe
                          </span>
                        )}
                      </div>
                    )
                  })()}
                  <Button
                    variant="primary"
                    onClick={handleGenerateWorldExtras}
                    disabled={generatingExtras}
                  >
                    {generatingExtras ? 'Generating...' : 'Generate Archetypes & Corruption Theme'}
                  </Button>
                </div>

                {health && (
                  <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-4">
                    <div className="flex items-baseline justify-between gap-3 mb-2">
                      <h4 className="text-sm font-semibold text-myth-ink">Campaign health</h4>
                      {health.assessed && health.score !== null ? (
                        <span className={`text-sm font-mono ${HEALTH_BAND_COLORS[health.band ?? 'fair']}`}>
                          {health.score}/100
                        </span>
                      ) : (
                        <span className="text-xs text-myth-ink-faint">not yet assessed</span>
                      )}
                    </div>
                    {!health.assessed ? (
                      <p className="text-xs text-myth-ink-faint">
                        Checked automatically every 5 scenes — this campaign hasn&apos;t reached its first check yet.
                      </p>
                    ) : (
                      <>
                        {health.needsIntervention && (
                          <p className="text-xs text-myth-danger mb-2">
                            This campaign needs your attention.
                          </p>
                        )}
                        {health.issues.length === 0 ? (
                          <p className="text-xs text-myth-ink-faint">No issues flagged at the last check.</p>
                        ) : (
                          <ul className="text-xs text-myth-ink-muted list-disc pl-4 space-y-1">
                            {health.issues.map((issue, i) => (
                              <li key={i}>{issue}</li>
                            ))}
                          </ul>
                        )}
                        {health.recommendations.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-myth-border">
                            <p className="text-xs font-medium text-myth-ink-muted mb-1">Suggested</p>
                            <ul className="text-xs text-myth-ink-faint list-disc pl-4 space-y-1">
                              {health.recommendations.map((rec, i) => (
                                <li key={i}>{rec}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {health.lastCheckedAt && (
                          <p className="text-[11px] text-myth-ink-faint mt-2">
                            Last checked {new Date(health.lastCheckedAt).toLocaleString()}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}

                {simulationSettings && (
                  <SettingDisclosure
                    title="World simulation"
                    summary={simulationSummary(simulationSettings)}
                    // Highlighted when a per-scene generator is on, which
                    // is the one thing on this page that silently costs
                    // money on every scene the table plays.
                    tone={hasPaidGenerators(simulationSettings) ? 'notable' : 'normal'}
                  >
                    <p className="text-xs text-myth-ink-faint mb-3">
                      How many factions/NPCs the world tick simulates each turn. Leave blank to use the default —
                      only campaigns whose roster has grown past it need to raise this.
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-myth-ink-muted mb-1">
                          Faction cap (default {simulationSettings.defaultFactionCap})
                        </label>
                        <Input
                          type="number"
                          min={1}
                          placeholder={String(simulationSettings.defaultFactionCap)}
                          value={simulationSettings.factionCap ?? ''}
                          onChange={(e) =>
                            setSimulationSettings({
                              ...simulationSettings,
                              factionCap: e.target.value === '' ? null : parseInt(e.target.value),
                            })
                          }
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-myth-ink-muted mb-1">
                          NPC cap (default {simulationSettings.defaultNpcCap})
                        </label>
                        <Input
                          type="number"
                          min={1}
                          placeholder={String(simulationSettings.defaultNpcCap)}
                          value={simulationSettings.npcCap ?? ''}
                          onChange={(e) =>
                            setSimulationSettings({
                              ...simulationSettings,
                              npcCap: e.target.value === '' ? null : parseInt(e.target.value),
                            })
                          }
                        />
                      </div>
                    </div>
                    <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-3">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <Checkbox
                          wrapperClassName="mt-1 h-4 w-4"
                          checked={simulationSettings.mapGenerationEnabled}
                          onChange={(e) =>
                            setSimulationSettings({
                              ...simulationSettings,
                              mapGenerationEnabled: e.target.checked,
                            })
                          }
                        />
                        <span>
                          <span className="block text-sm font-medium text-myth-ink">Generate battle maps</span>
                          <span className="block text-xs text-myth-ink-faint mt-1">
                            Off by default. When on, the first exchange of each new scene makes an extra call to
                            draw a map of the location — useful for tactical play, and a real cost per scene if your
                            table never opens the map. Older maps are cleaned up automatically as new ones are made.
                          </span>
                        </span>
                      </label>
                    </div>

                    <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-3">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <Checkbox
                          wrapperClassName="mt-1 h-4 w-4"
                          checked={simulationSettings.sceneImageGenerationEnabled}
                          onChange={(e) =>
                            setSimulationSettings({
                              ...simulationSettings,
                              sceneImageGenerationEnabled: e.target.checked,
                            })
                          }
                        />
                        <span>
                          <span className="block text-sm font-medium text-myth-ink">Generate scene illustrations</span>
                          <span className="block text-xs text-myth-ink-faint mt-1">
                            Off by default. When on, the first exchange of each new scene generates one
                            illustration from the resolved narration — a real, recurring cost per scene if your
                            table never looks at the image.
                          </span>
                        </span>
                      </label>
                    </div>

                    <div className="mt-4">
                      <label className="block text-sm font-medium text-myth-ink-muted mb-1">
                        World advances every N in-game hours (default {simulationSettings.defaultWorldTurnHours})
                      </label>
                      <p className="text-xs text-myth-ink-faint mb-2">
                        Factions and NPCs move with story time, not per action — the off-screen world advances once
                        this many fictional hours have passed in play. Lower = a more restless world.
                      </p>
                      <Input
                        wrapperClassName="w-full max-w-xs"
                        type="number"
                        min={1}
                        placeholder={String(simulationSettings.defaultWorldTurnHours)}
                        value={simulationSettings.worldTurnHours ?? ''}
                        onChange={(e) =>
                          setSimulationSettings({
                            ...simulationSettings,
                            worldTurnHours: e.target.value === '' ? null : parseInt(e.target.value),
                          })
                        }
                      />
                    </div>

                    <div className="mt-4">
                      <label htmlFor="time-speed" className="block text-sm font-medium text-myth-ink-muted mb-1">
                        Time between scenes
                      </label>
                      <p className="text-xs text-myth-ink-faint mb-2">
                        How fast the calendar moves while nobody is playing. It catches up once a day.
                        Faster time changes the seasons sooner, but factions and people still act about once a
                        day, and the date can jump in the middle of an open scene. Nearly still leaves the world
                        mostly waiting for you.
                      </p>
                      <Select
                        id="time-speed"
                        wrapperClassName="w-full max-w-xs"
                        value={String(
                          simulationSettings.timeScaleHoursPerRealHour === 1
                            ? null
                            : simulationSettings.timeScaleHoursPerRealHour
                        )}
                        onChange={(e) =>
                          setSimulationSettings({
                            ...simulationSettings,
                            timeScaleHoursPerRealHour: e.target.value === 'null' ? null : Number(e.target.value),
                          })
                        }
                      >
                        {TIME_SCALE_OPTIONS.map((option) => (
                          <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
                        ))}
                        {timeScaleLabel(simulationSettings.timeScaleHoursPerRealHour).startsWith('Custom') && (
                          <option value={String(simulationSettings.timeScaleHoursPerRealHour)}>
                            {timeScaleLabel(simulationSettings.timeScaleHoursPerRealHour)}
                          </option>
                        )}
                      </Select>
                    </div>
                    <Button
                      variant="primary"
                      className="mt-3"
                      onClick={handleSaveSimulationSettings}
                      disabled={saving}
                    >
                      {saving ? 'Saving...' : 'Save Simulation Settings'}
                    </Button>
                  </SettingDisclosure>
                )}
              </div>
            )}

            {/* NPCs Tab */}
            {activeTab === 'npcs' && (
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
            )}

            {/* Factions Tab */}
            {activeTab === 'factions' && (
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
            )}

            {/* Wars Tab — #126: campaign-wide momentum reasoning. Unlike
                Locations/Clocks this isn't a per-entity click: war momentum
                is cheap to compute for every ESCALATING war at once, so the
                one list call already returns the full reasoning trace and
                every card shows it immediately, no button needed. */}
            {activeTab === 'wars' && (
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
            )}

            {/* Locations Tab */}
            {activeTab === 'locations' && (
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
            )}

            {/* Clocks Tab */}
            {activeTab === 'clocks' && (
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
            )}

            {/* World Integrity Tab */}
            {activeTab === 'integrity' && (
              <IntegrityPanel campaignId={campaignId} worldMeta={campaign?.worldMeta ?? null} />
            )}

            {/* Lore Tab */}
            {activeTab === 'lore' && (
              <LoreManagerPanel campaignId={campaignId} />
            )}

            {/* Map Tab — faction relationships (rival/ally) + territory */}
            {activeTab === 'map' && (
              <div className="space-y-6">
                <SectionHeader
                  title="Map"
                  description="How the world's factions relate to each other, and who holds which locations — a bird's-eye view built from live faction/location data, not a drawn map."
                />
                <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
                  <h3 className="font-semibold text-myth-ink mb-1">Faction Relationships</h3>
                  <p className="text-xs text-myth-ink-faint mb-4">
                    Red dashed = rival, green solid = ally. Only active factions are shown.
                  </p>
                  {(() => {
                    const activeFactions = factions.filter((f) => f.isActive !== false)
                    if (activeFactions.length === 0) {
                      return <p className="text-sm text-myth-ink-faint italic">No active factions yet.</p>
                    }
                    const center = 160
                    const radius = 120
                    const positions = activeFactions.map((f, i) => {
                      const angle = (2 * Math.PI * i) / activeFactions.length - Math.PI / 2
                      return { id: f.id, name: f.name, x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle) }
                    })
                    const posById = new Map(positions.map((p) => [p.id, p]))
                    const edges: Array<{ from: string; to: string; type: 'RIVAL' | 'ALLY' }> = []
                    const seenPairs = new Set<string>()
                    for (const f of activeFactions) {
                      const rels = f.relationships || {}
                      for (const [otherId, rel] of Object.entries(rels)) {
                        if (!posById.has(otherId)) continue
                        const key = [f.id, otherId].sort().join(':')
                        if (seenPairs.has(key)) continue
                        seenPairs.add(key)
                        edges.push({ from: f.id, to: otherId, type: rel.type })
                      }
                    }
                    return (
                      <svg viewBox="0 0 320 320" className="w-full max-w-md mx-auto">
                        {edges.map((e, i) => {
                          const a = posById.get(e.from)!
                          const b = posById.get(e.to)!
                          return (
                            <line
                              key={i}
                              x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                              stroke={e.type === 'RIVAL' ? '#dc2626' : '#22c55e'}
                              strokeWidth={2}
                              strokeDasharray={e.type === 'RIVAL' ? '5 4' : undefined}
                              opacity={0.75}
                            />
                          )
                        })}
                        {positions.map((p) => (
                          <g key={p.id}>
                            <circle cx={p.x} cy={p.y} r={24} fill="#1c1410" stroke="#a8703a" strokeWidth={1.5} />
                            <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize={9} fill="#f2c98a">
                              {p.name.length > 10 ? p.name.slice(0, 9) + '…' : p.name}
                            </text>
                          </g>
                        ))}
                      </svg>
                    )
                  })()}
                </div>

                <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
                  <h3 className="font-semibold text-myth-ink mb-3">Territory</h3>
                  {locations.length === 0 ? (
                    <p className="text-sm text-myth-ink-faint italic">No locations tracked yet.</p>
                  ) : (
                    <div className="space-y-3">
                      {factions
                        .filter((f) => locations.some((l) => l.ownerFactionId === f.id))
                        .map((f) => (
                          <div key={f.id}>
                            <h4 className="text-sm font-semibold text-myth-ink">{f.name}</h4>
                            <p className="text-xs text-myth-ink-muted">
                              {locations.filter((l) => l.ownerFactionId === f.id).map((l) => l.name).join(', ')}
                            </p>
                          </div>
                        ))}
                      {locations.some((l) => !l.ownerFactionId) && (
                        <div>
                          <h4 className="text-sm font-semibold text-myth-ink-faint">Unclaimed</h4>
                          <p className="text-xs text-myth-ink-muted">
                            {locations.filter((l) => !l.ownerFactionId).map((l) => l.name).join(', ')}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Data & Advanced Tab — Export & Backup, Debug (tick preview +
                tick log; collapsed behind a disclosure), and Danger Zone. */}
            {activeTab === 'data' && campaign && (
              <DataAdvancedPanel
                campaignId={campaignId}
                campaignTitle={campaign.title}
                tickPreview={tickPreview}
                tickPreviewLoading={tickPreviewLoading}
                onPreviewTick={handlePreviewTick}
                worldEvents={worldEvents}
                worldEventsLoading={worldEventsLoading}
                worldEventsTurn={worldEventsTurn}
                onWorldEventsTurnChange={setWorldEventsTurn}
                onLoadWorldEvents={() => fetchWorldEvents(worldEventsTurn)}
                auditLog={auditLog}
                auditLogLoading={auditLogLoading}
                auditLogSceneId={auditLogSceneId}
                onAuditLogSceneIdChange={setAuditLogSceneId}
                onLoadAuditLog={() => fetchAuditLog(auditLogSceneId)}
                saving={saving}
                onDeleteCampaign={handleDeleteCampaign}
              />
            )}

            {/* Invites Tab */}
            {activeTab === 'invites' && (
              <div className="space-y-4">
                <SectionHeader
                  title="Invites"
                  description="Shareable join links for this campaign — set a use limit (or leave it unlimited) and share the link with whoever you want at the table."
                />
                <Button
                  variant="primary"
                  onClick={handleCreateInvite}
                >
                  Create New Invite
                </Button>

                <div className="space-y-2">
                  {invites.map((invite) => (
                    <div key={invite.id} className="rounded-lg border border-myth-border p-4">
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="text-sm font-mono">{invite.joinUrl}</p>
                          <p className="text-xs text-myth-ink-faint">
                            Uses: {invite.uses}/{invite.maxUses === 0 ? '∞' : invite.maxUses}
                            {invite.isExpired && ' (Expired)'}
                            {invite.isExhausted && ' (Exhausted)'}
                          </p>
                        </div>
                        <Button
                          variant="secondary" size="sm"
                          onClick={() => {
                            navigator.clipboard.writeText(invite.joinUrl)
                            alert('Invite link copied!')
                          }}
                        >
                          Copy
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Members Tab */}
            {activeTab === 'members' && (
              <div className="space-y-4">
                <SectionHeader
                  title="Members"
                  description="Everyone in this campaign. There is no human GM here — every member is a player, including whoever holds the admin role; admin controls campaign settings and moderation, not narration."
                />
                <div className="text-sm text-myth-ink-muted mb-4">
                  Total Members: {members.length}
                </div>

                <div className="space-y-2">
                  {members.map((member) => (
                    <div key={member.id} className="rounded-lg border border-myth-border p-4">
                      <div className="flex justify-between items-start">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <h3 className="font-semibold text-myth-ink">
                              {member.user.name || member.user.email}
                            </h3>
                            <span className={`px-2 py-1 rounded text-xs font-medium ${
                              member.role === 'ADMIN'
                                ? 'bg-myth-accent/10 text-myth-accent'
                                : 'bg-myth-ink/5 text-myth-ink-muted'
                            }`}>
                              {member.role}
                            </span>
                          </div>
                          <p className="text-sm text-myth-ink-muted">{member.user.email}</p>
                          <p className="text-xs text-myth-ink-faint mt-1">
                            Joined: {new Date(member.joinedAt).toLocaleDateString()} •
                            Characters: {member._count.characters}
                          </p>
                        </div>
                        <div className="flex gap-2">
                          <Select
                            className="disabled:opacity-50"
                            value={member.role}
                            onChange={(e) => handleChangeRole(member.user.id, e.target.value as 'ADMIN' | 'PLAYER')}
                            disabled={saving}
                          >
                            <option value="PLAYER">Player</option>
                            <option value="ADMIN">Admin</option>
                          </Select>
                          <Button
                            variant="danger" size="sm"
                            onClick={() => handleRemoveMember(member.user.id)}
                            disabled={saving}
                            title="Remove from campaign — they can rejoin with a new invite"
                          >
                            Remove
                          </Button>
                          {member.role !== 'ADMIN' && (
                            <Button
                              variant="danger" size="sm"
                              onClick={() => handleBanMember(member.user.id)}
                              disabled={saving}
                              title="Ban — removes them and blocks rejoining via invite link"
                            >
                              Ban
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Safety & Publishing Tab */}
            {activeTab === 'safety' && (
              <div className="space-y-8">
                <PublicChroniclePanel
                  chronicleShare={chronicleShare}
                  chronicleShareLoading={chronicleShareLoading}
                  onEnable={handleEnableChronicleShare}
                  onDisable={handleDisableChronicleShare}
                />

                {reportsLoading && <div className="text-sm text-myth-ink-muted">Loading safety data...</div>}

                {safetySettings && (
                  <div>
                    <h3 className="text-lg font-semibold text-myth-ink mb-1 font-display">Safety Settings</h3>
                    <p className="text-xs text-myth-ink-faint mb-3">
                      Lines are enforced in every scene MythOS narrates — never included, not even implied. Veils may happen off-page but are never described directly.
                    </p>
                    <div className="rounded-lg border border-myth-border p-4 space-y-4">
                      <div className="grid sm:grid-cols-2 gap-3">
                        <label className="flex items-center gap-2 text-sm text-myth-ink">
                          <Checkbox
                            checked={safetySettings.xCardEnabled}
                            onChange={(e) => setSafetySettings({ ...safetySettings, xCardEnabled: e.target.checked })}
                          />
                          X-Card enabled
                        </label>
                        <label className="flex items-center gap-2 text-sm text-myth-ink">
                          <Checkbox
                            checked={safetySettings.pauseOnXCard}
                            onChange={(e) => setSafetySettings({ ...safetySettings, pauseOnXCard: e.target.checked })}
                          />
                          Pause the scene when the X-Card is used
                        </label>
                        <div className="flex items-center gap-1.5">
                          <label className="flex items-center gap-2 text-sm text-myth-ink">
                            <Checkbox
                              checked={safetySettings.anonymousXCard}
                              onChange={(e) => setSafetySettings({ ...safetySettings, anonymousXCard: e.target.checked })}
                            />
                            Keep who used the X-Card anonymous
                          </label>
                          <FieldHelp
                            what="When on, the table sees that someone used the X-Card, but not who."
                            whoItAffects="What the rest of the table (everyone but you) sees in the X-Card notification."
                            whenToUse="Your group wants the safety net without any social pressure about who reached for it."
                          />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <label className="flex items-center gap-2 text-sm text-myth-ink">
                            <Checkbox
                              checked={safetySettings.xCardNotifyGMOnly}
                              onChange={(e) => setSafetySettings({ ...safetySettings, xCardNotifyGMOnly: e.target.checked })}
                            />
                            Notify GM only (not the whole table)
                          </label>
                          <FieldHelp
                            what="Restricts the X-Card notification to you alone — other players won't see that it was used at all."
                            whoItAffects="Whether non-GM players are notified when someone uses the X-Card."
                            whenToUse="You'd rather quietly redirect the scene than have the whole table know something was flagged."
                          />
                        </div>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium text-myth-ink-muted mb-1">Lines (hard limits, one per line)</label>
                          <Textarea
                            wrapperClassName="w-full"
                            value={linesText}
                            onChange={(e) => setLinesText(e.target.value)}
                            placeholder={'e.g. sexual violence\nharm to children'}
                            rows={4}
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-myth-ink-muted mb-1">Veils (soft limits, one per line)</label>
                          <Textarea
                            wrapperClassName="w-full"
                            value={veilsText}
                            onChange={(e) => setVeilsText(e.target.value)}
                            placeholder={'e.g. torture\ngraphic injury detail'}
                            rows={4}
                          />
                        </div>
                      </div>
                      <Button
                        variant="primary"
                        onClick={handleSaveSafetySettings}
                        disabled={savingSafetySettings}
                      >
                        {savingSafetySettings ? 'Saving...' : 'Save Safety Settings'}
                      </Button>
                    </div>
                  </div>
                )}

                <div>
                  <h3 className="text-lg font-semibold text-myth-ink mb-3 font-display">Content Reports</h3>
                  {reports.filter(r => r.status === 'PENDING' || r.status === 'REVIEWING').length === 0 ? (
                    <p className="text-sm text-myth-ink-faint">No open reports.</p>
                  ) : (
                    <div className="space-y-2">
                      {reports.filter(r => r.status === 'PENDING' || r.status === 'REVIEWING').map((report) => (
                        <div key={report.id} className="rounded-lg border border-myth-border p-4">
                          <div className="flex justify-between items-start gap-4">
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 rounded text-xs font-medium bg-myth-ink/10 text-myth-ink-muted">
                                  {report.contentType}
                                </span>
                                <span className="px-2 py-0.5 rounded text-xs font-medium bg-myth-danger/10 text-myth-danger">
                                  {report.severity}
                                </span>
                              </div>
                              <p className="text-sm text-myth-ink mt-2">{report.reason}</p>
                              {report.contentText && (
                                <p className="text-xs text-myth-ink-faint mt-1 italic">&ldquo;{report.contentText}&rdquo;</p>
                              )}
                              <p className="text-xs text-myth-ink-faint mt-1">
                                Reported {new Date(report.createdAt).toLocaleString()}
                              </p>
                            </div>
                            <div className="flex gap-2 flex-shrink-0">
                              <Button
                                variant="primary" size="sm"
                                onClick={() => handleResolveReport(report.id)}
                                disabled={saving}
                              >
                                Resolve
                              </Button>
                              <Button
                                variant="secondary" size="sm"
                                onClick={() => handleDismissReport(report.id)}
                                disabled={saving}
                              >
                                Dismiss
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-lg font-semibold text-myth-ink mb-3 font-display">X-Card History</h3>
                  {xcardHistory.length === 0 ? (
                    <p className="text-sm text-myth-ink-faint">No X-Card uses recorded.</p>
                  ) : (
                    <div className="space-y-2">
                      {xcardHistory.map((use: any) => (
                        <div key={use.id} className="rounded-lg border border-myth-border p-3 text-sm">
                          <span className="text-myth-ink font-medium">{use.trigger}</span>
                          {use.reason && <span className="text-myth-ink-muted"> — {use.reason}</span>}
                          <span className="text-xs text-myth-ink-faint block mt-1">
                            {new Date(use.createdAt).toLocaleString()}
                            {use.acknowledged ? ' • acknowledged' : ' • unacknowledged'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-lg font-semibold text-myth-ink mb-3 font-display">Banned Users</h3>
                  {bans.length === 0 ? (
                    <p className="text-sm text-myth-ink-faint">No one is banned from this campaign.</p>
                  ) : (
                    <div className="space-y-2">
                      {bans.map((ban: any) => (
                        <div key={ban.id} className="rounded-lg border border-myth-border p-4 flex justify-between items-start gap-4">
                          <div>
                            <p className="text-myth-ink font-medium">{ban.user?.name || ban.user?.email || ban.userId}</p>
                            <p className="text-sm text-myth-ink-muted">{ban.reason}</p>
                            <p className="text-xs text-myth-ink-faint mt-1">
                              Banned {new Date(ban.createdAt).toLocaleDateString()}
                              {ban.isPermanent ? ' • permanent' : ban.expiresAt ? ` • until ${new Date(ban.expiresAt).toLocaleDateString()}` : ''}
                            </p>
                          </div>
                          <Button
                            variant="secondary" size="sm"
                            onClick={() => handleUnbanMember(ban.userId)}
                            disabled={saving}
                          >
                            Unban
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

          </div>
        </div>
      </main>

      <TavernNav campaignId={campaignId} />
    </TavernPage>
  )
}
