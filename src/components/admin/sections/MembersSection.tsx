'use client'

import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Select } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import type { CampaignAdmin } from './useCampaignAdmin'

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useMembers(admin: CampaignAdmin) {
  const { campaignId, setSaving, setError, setSafetyLoaded, fetchData } = admin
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

  return { handleBanMember, handleRemoveMember, handleChangeRole }
}

export function MembersSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useMembers> }) {
  const { members, saving } = admin
  const { handleBanMember, handleRemoveMember, handleChangeRole } = section

  return (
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
  )
}
