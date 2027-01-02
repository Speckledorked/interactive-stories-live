'use client'

import type { AdminTabKey } from '@/components/admin/AdminNav'
import { useState, useEffect } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { DataAdvancedPanel } from '@/components/admin/DataAdvancedPanel'
import type { CampaignAdmin } from './useCampaignAdmin'

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useData(admin: CampaignAdmin, activeTab: AdminTabKey) {
  const { router, campaignId, setSaving, setError } = admin
  const [worldEvents, setWorldEvents] = useState<any[]>([])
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

  useEffect(() => {
    if (activeTab === 'data' && worldEvents.length === 0 && !worldEventsLoading) {
      fetchWorldEvents(worldEventsTurn)
    }
    if (activeTab === 'data' && auditLog === null && !auditLogLoading) {
      fetchAuditLog(auditLogSceneId)
    }
  }, [activeTab])

  return { worldEvents, worldEventsTurn, setWorldEventsTurn, worldEventsLoading, auditLog, auditLogLoading, auditLogSceneId, setAuditLogSceneId, tickPreview, tickPreviewLoading, fetchWorldEvents, fetchAuditLog, handlePreviewTick, handleDeleteCampaign }
}

export function DataSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useData> }) {
  const { campaignId, campaign, saving } = admin
  const { worldEvents, worldEventsTurn, setWorldEventsTurn, worldEventsLoading, auditLog, auditLogLoading, auditLogSceneId, setAuditLogSceneId, tickPreview, tickPreviewLoading, fetchWorldEvents, fetchAuditLog, handlePreviewTick, handleDeleteCampaign } = section
  if (!campaign) return null

  return (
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
  )
}
