'use client'

import type { AdminTabKey } from '@/components/admin/AdminNav'
import { useState, useEffect } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { PublicChroniclePanel } from '@/components/admin/PublicChroniclePanel'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldHelp } from '@/components/ui/field-help'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import type { CampaignAdmin } from './useCampaignAdmin'

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useSafety(admin: CampaignAdmin, activeTab: AdminTabKey) {
  const { campaignId, setSaving, setError, safetyLoaded, setSafetyLoaded } = admin
  const [reports, setReports] = useState<any[]>([])
  const [reportsLoading, setReportsLoading] = useState(false)
  const [bans, setBans] = useState<any[]>([])
  const [xcardHistory, setXcardHistory] = useState<any[]>([])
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

  useEffect(() => {
    if (activeTab === 'safety' && !safetyLoaded && !reportsLoading) {
      fetchSafetyData()
    }
    if (activeTab === 'safety' && chronicleShare === null && !chronicleShareLoading) {
      fetchChronicleShare()
    }
  }, [activeTab])

  return { reports, reportsLoading, bans, xcardHistory, safetySettings, setSafetySettings, linesText, setLinesText, veilsText, setVeilsText, savingSafetySettings, chronicleShare, chronicleShareLoading, handleEnableChronicleShare, handleDisableChronicleShare, handleSaveSafetySettings, handleResolveReport, handleDismissReport, handleUnbanMember }
}

export function SafetySection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useSafety> }) {
  const { saving } = admin
  const { reports, reportsLoading, bans, xcardHistory, safetySettings, setSafetySettings, linesText, setLinesText, veilsText, setVeilsText, savingSafetySettings, chronicleShare, chronicleShareLoading, handleEnableChronicleShare, handleDisableChronicleShare, handleSaveSafetySettings, handleResolveReport, handleDismissReport, handleUnbanMember } = section

  return (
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
  )
}
