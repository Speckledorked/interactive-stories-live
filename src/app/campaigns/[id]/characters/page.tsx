'use client'

import { playerName } from '@/lib/playerName'
import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import type { Character } from '@prisma/client'
import { User, Home, Scroll } from 'lucide-react'
import { authenticatedFetch, getUser, isAuthenticated, setLastCampaignId } from '@/lib/clientAuth'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { SubNavTabs } from '@/components/ui/SubNavTabs'
import { EmptyState } from '@/components/ui/empty-state'
import CharacterAvatar from '@/components/character/CharacterAvatar'
import { HEADER_OFFSET_SUBROW } from '@/components/tavern/headerOffset'

type Member = Pick<Character, 'id' | 'name' | 'userId' | 'portraitUrl' | 'description'> & { user?: { name: string | null } }

export default function CharactersListPage() {
  const router = useRouter()
  const params = useParams()
  const campaignId = params.id as string

  const [characters, setCharacters] = useState<Member[]>([])
  const [campaign, setCampaign] = useState<object | null>(null)
  const [userRole, setUserRole] = useState<'ADMIN' | 'PLAYER' | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    loadData()
  }, [campaignId])

  const loadData = async () => {
    try {
      setLoading(true)

      const campaignResponse = await authenticatedFetch(
        `/api/campaigns/${campaignId}`
      )
      if (campaignResponse.ok) {
        const campaignData = await campaignResponse.json()
        setCampaign(campaignData.campaign)
        setUserRole(campaignData.userRole)
        setLastCampaignId(campaignId)

        if (campaignData.campaign?.characters) {
          // Your own first.
          const mine = (c: Member) => c.userId === getUser()?.id
          setCharacters([...campaignData.campaign.characters].sort((a, b) => Number(mine(b)) - Number(mine(a))))
        }
      } else {
        setError('Campaign not found')
      }
    } catch (err) {
      setError('Failed to load characters')
    } finally {
      setLoading(false)
    }
  }

  if (loading) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Characters" campaignId={campaignId} />
        <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16`}>
          <div className="flex justify-center py-16">
            <div className="h-16 w-16 animate-spin rounded-full border-b-2 border-myth-accent" />
          </div>
        </main>
      </TavernPage>
    )
  }

  if (error || !campaign) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Characters" campaignId={campaignId} />
        <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16 text-center`}>
          <h2 className="mb-4 text-2xl font-bold text-myth-danger">Error</h2>
          <p className="mb-4 text-myth-ink-muted">{error || 'Campaign not found'}</p>
          <Link href="/campaigns" className="text-myth-accent hover:text-myth-accent-hover">
            Back to Campaigns
          </Link>
        </main>
      </TavernPage>
    )
  }

  return (
    <TavernPage>
      <TavernHeader
        backHref={`/campaigns/${campaignId}`}
        title="Characters"
        campaignId={campaignId}
        isAdmin={userRole === 'ADMIN'}
        subrow={
          <nav className="max-w-6xl mx-auto px-4 flex items-center gap-2 text-sm border-t border-myth-border pt-2 pb-0">
            <SubNavTabs
              tabs={[
                { key: 'overview', label: 'Overview', icon: Home, href: `/campaigns/${campaignId}` },
                { key: 'story', label: 'Story', icon: Scroll, href: `/campaigns/${campaignId}/story` },
                { key: 'characters', label: 'Characters', icon: User },
              ]}
              activeKey="characters"
            />
          </nav>
        }
      />

      <main className={`max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-28`}>
        {characters.length === 0 ? (
          <EmptyState
            title="Nobody is here yet."
            description="Decide who you are, and step in."
            action={{ label: 'Make your character', href: `/campaigns/${campaignId}?create=character` }}
          />
        ) : (
          <>
          {!characters.some((c) => c.userId === getUser()?.id) && (
            <EmptyState
              className="mb-6"
              title="You are not among them yet."
              action={{ label: 'Make your character', href: `/campaigns/${campaignId}?create=character` }}
            />
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {characters.map((character) => (
              <Link
                key={character.id}
                href={`/campaigns/${campaignId}/characters/${character.id}`}
                className="group block rounded-lg border border-myth-border bg-myth-surface p-6 transition-colors hover:border-myth-border-strong"
              >
                <div className="mb-4 flex items-center gap-4">
                  <CharacterAvatar name={character.name} imageUrl={character.portraitUrl} size="lg" />
                  <h3 className="font-display text-xl font-semibold text-myth-ink">{character.name}</h3>
                </div>

                {character.description && (
                  <p className="mb-4 line-clamp-2 text-sm leading-relaxed text-myth-ink-muted">
                    {character.description}
                  </p>
                )}

                {character.user && (
                  <div className="mt-4 border-t border-myth-border pt-4">
                    <p className="flex items-center gap-2 text-xs text-myth-ink-faint">
                      <User className="h-3 w-3" />
                      {playerName(character.user)}
                    </p>
                  </div>
                )}
              </Link>
            ))}
          </div>
          </>
        )}
      </main>

      <TavernNav campaignId={campaignId} />
    </TavernPage>
  )
}
