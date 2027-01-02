'use client'

import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import type { CampaignAdmin } from './useCampaignAdmin'

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useInvites(admin: CampaignAdmin) {
  const { campaignId, setError, fetchData } = admin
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

  return { handleCreateInvite }
}

export function InvitesSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useInvites> }) {
  const { invites } = admin
  const { handleCreateInvite } = section

  return (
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
  )
}
