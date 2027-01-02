'use client'

// What more than one section of the campaign admin screen needs: the campaign,
// everything in it, and whether something is being saved.

import { useRouter, useParams } from 'next/navigation'
import { useState, useEffect } from 'react'
import type { HealthBand } from '@/lib/game/campaignHealthBands'
import { authenticatedFetch, setLastCampaignId } from '@/lib/clientAuth'
import type { Campaign, NPC, Faction, Location, Clock, Member } from './types'

export function useCampaignAdmin() {
  const router = useRouter()
  const params = useParams()
  const campaignId = params.id as string
  const [loading, setLoading] = useState(true)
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [safetyLoaded, setSafetyLoaded] = useState(false)
  useEffect(() => {
    fetchData()
  }, [])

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

  return {
    router, campaignId, loading, campaign, setCampaign, npcs, setNpcs, factions, setFactions, locations, setLocations, characters, clocks, invites, members, simulationSettings, setSimulationSettings, health, saving, setSaving, error, setError, safetyLoaded, setSafetyLoaded, fetchData,
  }
}

export type CampaignAdmin = ReturnType<typeof useCampaignAdmin>
