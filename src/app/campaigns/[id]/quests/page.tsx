'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { authenticatedFetch, isAuthenticated, setLastCampaignId } from '@/lib/clientAuth'
import { fontDisplay } from '@/lib/fonts'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { EventTrace } from '@/components/world/EventTrace'
import { EmptyState } from '@/components/ui/empty-state'
import CharacterAvatar from '@/components/character/CharacterAvatar'
import { HEADER_OFFSET } from '@/components/tavern/headerOffset'

type QuestStatus = 'OFFERED' | 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'ABANDONED' | 'LAPSED'

interface Quest {
  id: string
  name: string
  description: string
  objective: string | null
  givenBy: string | null
  giverPortraitUrl?: string | null
  reward: string | null
  because?: { eventId: string; text: string } | null
  status: QuestStatus
  progressLog: string | null
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

interface Campaign {
  id: string
  // `title`, not `name` — the Prisma model has no `name` column. A local
  // shape that invented one type-checked cleanly and rendered the `||`
  // fallback forever, so the header read "Campaign" on every campaign.
  title: string
}

const STATUS_GROUPS: { status: QuestStatus; label: string }[] = [
  { status: 'OFFERED', label: 'Asked of you' },
  { status: 'ACTIVE', label: 'Active' },
  { status: 'COMPLETED', label: 'Completed' },
  { status: 'FAILED', label: 'Failed' },
  { status: 'ABANDONED', label: 'Abandoned' },
  { status: 'LAPSED', label: 'Passed by' },
]

/** Asked for, and never taken on. */
const isAsk = (status: QuestStatus) => status === 'OFFERED' || status === 'LAPSED'

const STATUS_BADGE: Partial<Record<QuestStatus, string>> = {
  ACTIVE: 'text-myth-info bg-myth-info/10 border-myth-info/30',
  COMPLETED: 'text-myth-good bg-myth-good/10 border-myth-good/30',
  FAILED: 'text-myth-danger bg-myth-danger/10 border-myth-danger/30',
  ABANDONED: 'text-myth-ink-faint bg-myth-surface-sunken border-myth-border',
}

// The last appended beat, not the full log - a quest log entry should read
// as "where this stands now," not a scroll of every past update.
function lastProgressBeat(progressLog: string | null): string | null {
  if (!progressLog) return null
  const lines = progressLog.split('\n').map(l => l.trim()).filter(Boolean)
  return lines.length > 0 ? lines[lines.length - 1] : null
}

export default function QuestsPage() {
  const params = useParams()
  const router = useRouter()
  const campaignId = params?.id as string

  const [campaign, setCampaign] = useState<Campaign | null>(null)
  const [quests, setQuests] = useState<Quest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [traced, setTraced] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    if (campaignId) {
      loadQuests()
    }
  }, [campaignId])

  const loadQuests = async () => {
    try {
      const campaignResponse = await authenticatedFetch(`/api/campaigns/${campaignId}`)
      if (campaignResponse.ok) {
        const campaignData = await campaignResponse.json()
        setCampaign(campaignData.campaign)
        setLastCampaignId(campaignId)
      }

      const questsResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/quests`)
      if (questsResponse.ok) {
        const questsData = await questsResponse.json()
        setQuests(questsData.quests || [])
      } else {
        setError('Failed to load quests')
      }
    } catch (err) {
      setError('Failed to load quests')
    } finally {
      setLoading(false)
    }
  }

  if (loading) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Quests" campaignId={campaignId} />
        <main className={`max-w-4xl mx-auto px-4 ${HEADER_OFFSET} pb-16`}>
          <div className="flex justify-center py-16">
            <div className="h-16 w-16 animate-spin rounded-full border-b-2 border-myth-accent" />
          </div>
        </main>
      </TavernPage>
    )
  }

  if (error) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Quests" campaignId={campaignId} />
        <main className={`max-w-4xl mx-auto px-4 ${HEADER_OFFSET} pb-16`}>
          <div className="rounded-lg border border-myth-danger/30 bg-myth-danger/10 p-6">
            <p className="text-myth-danger">{error}</p>
          </div>
        </main>
      </TavernPage>
    )
  }

  const activeCount = quests.filter(q => q.status === 'ACTIVE').length

  return (
    <TavernPage>
      <TavernHeader backHref={`/campaigns/${campaignId}`} title="Quests" campaignId={campaignId} />

      <main className={`max-w-4xl mx-auto px-4 ${HEADER_OFFSET} pb-28`}>
        <p className="mb-6 text-sm text-myth-ink-faint">
          {campaign?.title || 'Campaign'} — {activeCount} active {activeCount === 1 ? 'quest' : 'quests'}
        </p>

        {quests.length === 0 ? (
          <EmptyState
            title="No quests yet"
            description="They come from the people you meet, and from people who hear of you and need help"
          />
        ) : (
          <div className="space-y-8">
            {STATUS_GROUPS.map(({ status, label }) => {
              const group = quests.filter(q => q.status === status)
              if (group.length === 0) return null

              return (
                <div key={status}>
                  <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-myth-ink-faint">
                    {label} ({group.length})
                  </h2>
                  {/* Quest descriptions are narrative content meant to be
                      read — flowing/divided, not individually boxed (see
                      docs/design-system.md). */}
                  <div className="divide-y divide-myth-border">
                    {group.map((quest) => {
                      const lastBeat = lastProgressBeat(quest.progressLog)
                      return (
                        <div key={quest.id} className="py-5 first:pt-0">
                          <div className="mb-2 flex items-start justify-between gap-4">
                            <h3 className={`${fontDisplay.className} text-lg font-semibold text-myth-ink`}>{quest.name}</h3>
                            {STATUS_BADGE[quest.status] && (
                              <span className={`text-xs font-medium border rounded px-2 py-1 whitespace-nowrap ${STATUS_BADGE[quest.status]}`}>
                                {quest.status.charAt(0) + quest.status.slice(1).toLowerCase()}
                              </span>
                            )}
                          </div>

                          <p className="mb-3 whitespace-pre-wrap text-sm leading-relaxed text-myth-ink-muted">
                            {quest.description}
                          </p>

                          {quest.objective && (
                            <p className="mb-1 text-sm text-myth-ink-muted">
                              <span className="text-myth-ink-faint">{isAsk(quest.status) ? 'What they want: ' : 'Objective: '}</span>{quest.objective}
                            </p>
                          )}
                          {quest.givenBy && (
                            <div className="mb-1 flex items-center gap-2 text-sm text-myth-ink-muted">
                              {quest.giverPortraitUrl && (
                                <CharacterAvatar name={quest.givenBy} imageUrl={quest.giverPortraitUrl} size="sm" />
                              )}
                              <p><span className="text-myth-ink-faint">{isAsk(quest.status) ? 'Asked by: ' : 'Given by: '}</span>{quest.givenBy}</p>
                            </div>
                          )}
                          {quest.reward && (
                            <p className="mb-1 text-sm text-myth-ink-muted">
                              <span className="text-myth-ink-faint">{isAsk(quest.status) ? 'What they can give: ' : 'Reward: '}</span>{quest.reward}
                            </p>
                          )}

                          {quest.because && (
                            <details className="mb-1 text-sm text-myth-ink-muted" onToggle={(e) => { const { open } = e.currentTarget; setTraced((was) => ({ ...was, [quest.id]: open })) }}>
                              <summary className="flex min-h-[44px] cursor-pointer items-center hover:text-myth-ink">
                                <span><span className="text-myth-ink-faint">Because: </span><span className="underline decoration-dotted underline-offset-4">{quest.because.text}</span></span>
                              </summary>
                              {traced[quest.id] && <EventTrace campaignId={campaignId} eventId={quest.because.eventId} className="" />}
                            </details>
                          )}
                          {quest.status === 'OFFERED' && (
                            <p className="mt-2 text-sm italic text-myth-ink-faint">Say yes, say no or ask for more in a scene. They will not wait forever.</p>
                          )}

                          {lastBeat && (
                            <div className="mt-3 border-t border-myth-border pt-3">
                              <p className="mb-1 text-xs text-myth-ink-faint">Latest</p>
                              <p className="text-sm text-myth-ink-muted">{lastBeat}</p>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </main>

      <TavernNav campaignId={campaignId} />
    </TavernPage>
  )
}
