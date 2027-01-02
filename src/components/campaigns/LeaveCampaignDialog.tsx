'use client'

import { playerName } from '@/lib/playerName'
import { useEffect, useState } from 'react'
import { authenticatedFetch, getUser } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Select } from '@/components/ui/select'

interface Member {
  userId: string
  role: 'ADMIN' | 'PLAYER'
  user: { name: string | null }
  characterName: string | null
}

/** Asks before leaving, and who takes over when nobody else runs the campaign. */
export function LeaveCampaignDialog({ campaign, onClose, onLeft }: {
  campaign: { id: string; title: string; userRole: 'ADMIN' | 'PLAYER' }
  onClose: () => void
  onLeft: () => void
}) {
  const isAdmin = campaign.userRole === 'ADMIN'
  // Null until known: an admin cannot be let go before then.
  const [others, setOthers] = useState<Member[] | null>(isAdmin ? null : [])
  const [successorId, setSuccessorId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isAdmin) return
    authenticatedFetch(`/api/campaigns/${campaign.id}/members`)
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const me = getUser()?.id
        setOthers((await response.json()).members.filter((m: Member) => m.userId !== me))
      })
      .catch(() => setError('Could not load who else is here. Close this and try again.'))
  }, [campaign.id, isAdmin])

  const needsSuccessor = isAdmin && others !== null && !others.some((m) => m.role === 'ADMIN')

  const leave = async () => {
    setBusy(true)
    setError('')
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaign.id}/leave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(needsSuccessor ? { successorId } : {}),
      })
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not leave. Try again.')
      onLeft()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not leave. Try again.')
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <div className="space-y-4 p-6">
          <DialogTitle className="pr-8">Leave {campaign.title}?</DialogTitle>
          <p className="text-sm text-myth-ink-muted">
            Your character stays in the world, and the story will say why they have gone. A turn you have sent that is still waiting for others is taken back. If you return with a new invite, your character is yours again.
          </p>
          {needsSuccessor && (
            <label className="block text-sm text-myth-ink">
              Who takes over?
              <Select className="mt-1" value={successorId} onChange={(e) => setSuccessorId(e.target.value)}>
                <option value="">Choose somebody</option>
                {others.map((m) => <option key={m.userId} value={m.userId}>{playerName(m.user, m.characterName)}</option>)}
              </Select>
            </label>
          )}
          {error && <p role="alert" className="text-sm text-myth-danger">{error}</p>}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={onClose} disabled={busy}>Stay</Button>
            <Button variant="danger" onClick={leave} disabled={busy || others === null || (needsSuccessor && !successorId)}>
              {busy ? 'Leaving...' : 'Leave campaign'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
