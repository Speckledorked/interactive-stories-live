'use client'

import { useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { authenticatedFetch, getUser, isAuthenticated, setLastCampaignId } from '@/lib/clientAuth'
import { RankPower } from '@/components/character/RankPower'
import CharacterSheetDisplay from '@/components/character/CharacterSheetDisplay'
import type { CharacterSheet, SheetCampaign } from '@/lib/game/characterSheet'
import type { WordField } from '@/lib/game/wordLimits'
import type { DowntimeActivity } from '@/components/downtime/Downtime'
import CharacterKnowledgePanel from '@/components/character/CharacterKnowledgePanel'
import CharacterFactionPanel from '@/components/character/CharacterFactionPanel'
import CharacterSecretsPanel from '@/components/character/CharacterSecretsPanel'
import { pusherClient } from '@/lib/pusher'
import { Home, Scroll, User } from 'lucide-react'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { SubNavTabs } from '@/components/ui/SubNavTabs'
import { HEADER_OFFSET_SUBROW } from '@/components/tavern/headerOffset'
import { campaignChannel } from '@/lib/realtime/channels'

export default function CharacterPage() {
  const router = useRouter()
  const params = useParams()
  const campaignId = params.id as string
  const characterId = params.characterId as string

  const [character, setCharacter] = useState<CharacterSheet | null>(null)
  const [campaign, setCampaign] = useState<{ userRole: 'ADMIN' | 'PLAYER'; campaign: SheetCampaign & { title: string } } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downtimeActivities, setDowntimeActivities] = useState<DowntimeActivity[]>([])
  const [downtimeSuggestions, setDowntimeSuggestions] = useState<string[]>([])
  // #172: two `scene:resolved` events firing in quick succession (two
  // exchanges resolving back-to-back) used to race — loadData() had no way
  // to tell an in-flight call it had been superseded, so whichever fetch
  // happened to settle last won, not necessarily the one triggered by the
  // more recent event. Every setState below is gated on still being the
  // most recently started load.
  const loadRequestIdRef = useRef(0)

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    loadData()
  }, [campaignId, characterId])

  // Live-update character sheet when a scene resolves
  useEffect(() => {
    if (!pusherClient) return

    const channel = pusherClient.subscribe(campaignChannel(campaignId))

    channel.bind('scene:resolved', () => {
      loadData()
    })

    return () => {
      if (pusherClient) {
        pusherClient.unsubscribe(campaignChannel(campaignId))
      }
    }
  }, [campaignId])

  const loadData = async () => {
    const requestId = ++loadRequestIdRef.current
    const isStale = () => requestId !== loadRequestIdRef.current

    try {
      setLoading(true)

      // Load campaign info
      const campaignResponse = await authenticatedFetch(
        `/api/campaigns/${campaignId}`
      )
      if (isStale()) return
      if (campaignResponse.ok) {
        const campaignData = await campaignResponse.json()
        if (isStale()) return
        setCampaign(campaignData)
        setLastCampaignId(campaignId)
      }

      // Load character info
      const characterResponse = await authenticatedFetch(
        `/api/campaigns/${campaignId}/characters/${characterId}`
      )
      if (isStale()) return
      if (characterResponse.ok) {
        const characterData = await characterResponse.json()
        if (isStale()) return
        setCharacter(characterData)
      } else {
        setError('Character not found')
      }

      // Load downtime activities and suggestions
      const [activitiesRes, suggestionsRes] = await Promise.all([
        authenticatedFetch(`/api/characters/${characterId}/dynamic-downtime?includeCompleted=true`),
        authenticatedFetch(`/api/characters/${characterId}/dynamic-downtime/suggestions`).catch(() => null)
      ])
      if (isStale()) return
      if (activitiesRes.ok) {
        setDowntimeActivities(await activitiesRes.json())
      }
      if (suggestionsRes?.ok) {
        const data = await suggestionsRes.json()
        if (isStale()) return
        setDowntimeSuggestions(data.suggestions || [])
      }
    } catch (err) {
      if (!isStale()) setError('Failed to load character')
    } finally {
      if (!isStale()) setLoading(false)
    }
  }

  /** Send something about downtime. Returns what to tell the player if it could not be done. */
  const sendDowntime = async (url: string, body: object): Promise<string | null> => {
    try {
      const response = await authenticatedFetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      if (!response.ok) return (await response.json().catch(() => null))?.error ?? 'That did not go through. Try again in a moment.'
      const activitiesRes = await authenticatedFetch(`/api/characters/${characterId}/dynamic-downtime?includeCompleted=true`)
      if (activitiesRes.ok) setDowntimeActivities(await activitiesRes.json())
      return null
    } catch {
      return 'That did not go through. Try again in a moment.'
    }
  }

  /** Keep what the player wrote of their character. Returns what to tell them if it could not be kept. */
  const write = async (field: WordField, text: string): Promise<string | null> => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/characters/${characterId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: text }),
      })
      const answer = await response.json().catch(() => null)
      if (!response.ok) return answer?.error ?? 'That could not be saved. Try again in a moment.'
      setCharacter((was) => was && { ...was, [field]: answer.character[field] })
      return null
    } catch {
      return 'That could not be saved. Try again in a moment.'
    }
  }

  // Only the first time: a scene ending elsewhere must not take away what is being written.
  if (loading && character?.id !== characterId) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Loading…" campaignId={campaignId} />
        <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16`}>
          <div className="flex justify-center py-16">
            <div className="h-16 w-16 animate-spin rounded-full border-b-2 border-myth-accent" />
          </div>
        </main>
      </TavernPage>
    )
  }

  if (error || !character) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Character" campaignId={campaignId} />
        <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16 text-center`}>
          <h2 className="mb-4 text-2xl font-bold text-myth-danger">Error</h2>
          <p className="mb-4 text-myth-ink-muted">{error || 'Character not found'}</p>
          <Link href={`/campaigns/${campaignId}`} className="text-myth-accent hover:text-myth-accent-hover">
            Back to Campaign
          </Link>
        </main>
      </TavernPage>
    )
  }

  return (
    <TavernPage>
      <TavernHeader
        backHref={`/campaigns/${campaignId}`}
        title={character.name}
        campaignId={campaignId}
        isAdmin={campaign?.userRole === 'ADMIN'}
        subrow={
          <nav className="max-w-6xl mx-auto px-4 flex items-center gap-2 text-sm border-t border-myth-border pt-2 pb-0">
            <SubNavTabs
              tabs={[
                { key: 'overview', label: 'Overview', icon: Home, href: `/campaigns/${campaignId}` },
                { key: 'story', label: 'Story', icon: Scroll, href: `/campaigns/${campaignId}/story` },
                { key: 'character', label: 'Character', icon: User },
              ]}
              activeKey="character"
            />
          </nav>
        }
      />

      <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-28`}>
        <div className="mb-2 flex min-h-[44px] items-center justify-between gap-3 text-sm">
          <span className="min-w-0 truncate text-myth-ink-faint">{campaign?.campaign?.title}</span>
          {character.userId === getUser()?.id && character.isAlive !== false && (
            <Link href={`/campaigns/${campaignId}/story`} className="inline-flex min-h-[44px] flex-shrink-0 items-center font-medium text-myth-accent hover:text-myth-accent-hover">
              Play as {character.name} →
            </Link>
          )}
        </div>

        {character.rankChoices && (
          <RankPower key={`power-${characterId}`} campaignId={campaignId} characterId={characterId} name={character.name} options={character.rankChoices} onChosen={loadData} />
        )}

        {/* Character Sheet (Downtime is one of its tabs) */}
        <CharacterSheetDisplay
          character={character}
          campaign={campaign?.campaign}
          canPaintPortrait={campaign?.userRole === 'ADMIN' || character.userId === getUser()?.id}
          downtimeActivities={downtimeActivities}
          downtimeSuggestions={downtimeSuggestions}
          onWrite={write}
          onSpendDowntime={(description, instead) => sendDowntime(`/api/characters/${characterId}/dynamic-downtime`, { description, instead })}
          onAnswerDowntime={(eventId, response) => sendDowntime(`/api/dynamic-downtime-events/${eventId}/respond`, { response })}
        />

        {/* #520: information latency, finally readable. Self-fetching and
            owner-scoped — see the component for why it is not a prop on
            the sheet above. Renders nothing when there is nothing known. */}
        <CharacterKnowledgePanel campaignId={campaignId} characterId={characterId} />
        {(campaign?.userRole === 'ADMIN' || character.userId === getUser()?.id) && (
          <>
            <CharacterFactionPanel key={`rule-${characterId}`} campaignId={campaignId} characterId={characterId} />
            <CharacterSecretsPanel key={characterId} campaignId={campaignId} characterId={characterId} canAdd={character.userId === getUser()?.id} />
          </>
        )}
      </main>

      <TavernNav campaignId={campaignId} />
    </TavernPage>
  )
}
