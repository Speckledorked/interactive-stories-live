// Somebody whose rank is built on a power that was never written down. They
// tap what it is, and this goes away for good.

'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { authenticatedFetch } from '@/lib/clientAuth'
import { PowerChoices, type PowerOption } from './PowerChoices'

export function RankPower({ campaignId, characterId, name, options, onChosen }: {
  campaignId: string
  characterId: string
  name: string
  options: PowerOption[]
  onChosen: () => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const keep = async () => {
    setSaving(true)
    setProblem(null)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/characters/${characterId}/rank-power`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ powerId: picked }),
      })
      if (response.ok) return onChosen()
      setProblem((await response.json().catch(() => null))?.error ?? 'That did not go through. Try again in a moment.')
    } catch {
      setProblem('That did not go through. Try again in a moment.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-myth-accent/40 bg-myth-surface p-5">
      <PowerChoices label={`${name}'s rank is built on a power, and nobody wrote down which. What do they hold?`} options={options} value={picked} onChange={setPicked} />
      {problem && <p role="alert" className="mt-3 text-sm text-myth-danger">{problem}</p>}
      {picked && <Button size="sm" className="mt-3" loading={saving} onClick={keep}>That is the one</Button>}
    </section>
  )
}
