// src/app/campaigns/[id]/page.tsx
// Campaign lobby - shows campaign info, players, characters
// UPDATED WITH PHASE 8 COMMUNICATION FEATURES

'use client'

import { playerName } from '@/lib/playerName'
import { useEffect, useState } from 'react'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { authenticatedFetch, isAuthenticated, getUser, setLastCampaignId } from '@/lib/clientAuth'
import EnhancedCreateCharacterForm from "@/components/forms/EnhancedCreateCharacterForm"
import { WorldUpdateCard } from '@/components/campaign/WorldUpdateCard'
import QuickStartCharacterForm from "@/components/forms/QuickStartCharacterForm"
import ChatPanel from '@/components/chat/ChatPanel'
import NotesPanel from '@/components/notes/NotesPanel'
import { PlayerMapViewer } from '@/components/maps/PlayerMapViewer'
import { WorldMap } from '@/components/maps/WorldMap'
import InviteModal from '@/components/campaigns/InviteModal'
import { Home, Scroll, MessageSquare, StickyNote, Map as MapIcon } from 'lucide-react'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { EmptyState } from '@/components/ui/empty-state'
import { SectionHeader } from '@/components/ui/section-header'
import { CampaignHero } from '@/components/campaigns/lobby/CampaignHero'
import { CharacterRoster } from '@/components/campaigns/lobby/CharacterRoster'
import { DeletedCharacters } from '@/components/campaigns/lobby/DeletedCharacters'
import { PlayersPanel } from '@/components/campaigns/lobby/PlayersPanel'
import { WorldChronicle } from '@/components/campaigns/lobby/WorldChronicle'
import { CurrentObjective } from '@/components/campaigns/lobby/CurrentObjective'
import { WorldGlance } from '@/components/campaigns/lobby/WorldGlance'
import { WorldToday } from '@/components/campaigns/lobby/WorldToday'
import { PhoneFold } from '@/components/ui/phone-fold'
import { nextStep } from '@/lib/game/nextStep'
import { deriveSeason, formatInGameDate, timeOfDayFromHours } from '@/lib/game/calendar'
import type { ChronicleGlance } from '@/lib/game/chronicleTypes'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tabs } from '@/components/ui/tabs'
import { Timeline, TimelineItem } from '@/components/ui/timeline'
import { useLiveGameHours } from '@/hooks/useLiveGameHours'
import { HEADER_OFFSET_SUBROW } from '@/components/tavern/headerOffset'

interface CampaignData {
  campaign: any
  userRole: 'ADMIN' | 'PLAYER'
}

const VALID_TABS = ['overview', 'chat', 'notes', 'maps', 'progression'] as const
type LobbyTab = (typeof VALID_TABS)[number]

// The lobby shows a window onto the away-recap, not the whole thing —
// an unbounded list on a phone pushes everything below it off the page.
const RECENT_EVENT_LIMIT = 5

export default function CampaignLobbyPage() {
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const campaignId = params.id as string

  const initialTab = (VALID_TABS as readonly string[]).includes(searchParams.get('tab') || '')
    ? (searchParams.get('tab') as LobbyTab)
    : 'overview'

  const [data, setData] = useState<CampaignData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // #495: the creation form lived behind lobby state with no URL, so
  // nothing elsewhere in the app could send anyone to it — which is why the
  // story page had no CTA to offer a player with no character. Honouring a
  // param makes it a real destination.
  const [showCreateCharacter, setShowCreateCharacter] = useState(
    searchParams.get('create') === 'character'
  )
  // #508: which creation path the modal is showing. Starts on the quick
  // one and only ever moves to 'full' — either because the player asked
  // for it, or because this campaign has no archetype that carries stats.
  // Not reset on close: someone who chose the detailed form once should
  // not have to choose it again every time they open this.
  const [characterMode, setCharacterMode] = useState<'quick' | 'full'>('quick')
  const [activeTab, setActiveTabState] = useState<LobbyTab>(initialTab)

  const setActiveTab = (tab: LobbyTab) => {
    setActiveTabState(tab)
    router.replace(`/campaigns/${campaignId}${tab === 'overview' ? '' : `?tab=${tab}`}`, { scroll: false })
  }
  const [deletingCharacterId, setDeletingCharacterId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [maps, setMaps] = useState<any[]>([])
  const [mapsLoading, setMapsLoading] = useState(false)
  const [showCreateMap, setShowCreateMap] = useState(false)
  const [newMapName, setNewMapName] = useState('')
  const [newMapDescription, setNewMapDescription] = useState('')
  const [creatingMap, setCreatingMap] = useState(false)
  const [campaignLogs, setCampaignLogs] = useState<any[]>([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [logsHasMore, setLogsHasMore] = useState(false)
  const [loadingEarlierLogs, setLoadingEarlierLogs] = useState(false)
  // Campaign-wide scene count from the server (#234) — the milestone
  // progress bar needs the real total, not just however many entries
  // happen to be loaded into campaignLogs at the moment.
  const [logsSceneCount, setLogsSceneCount] = useState(0)
  const [regeneratingLogs, setRegeneratingLogs] = useState(false)
  const [regenerateLogsResult, setRegenerateLogsResult] = useState('')
  const [showInviteModal, setShowInviteModal] = useState(false)
  const [awayRecap, setAwayRecap] = useState<{ awayLabel: string; events: Array<{ id: string; title: string; summary: string }> } | null>(null)
  // #396: the durable half of the recap, read off WorldEvent. The narrated
  // feed above can only ever carry faction/NPC beats; this is where a
  // returning player learns a clock advanced, a place changed, or a war
  // ended while they were gone.
  const [awayJournal, setAwayJournal] = useState<{
    turnRange: { from: number; to: number } | null
    totalEvents: number
    entries: Array<{ id: string; turnNumber: number; category: string; categoryLabel: string; line: string }>
  } | null>(null)
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([])
  const [blockingUserId, setBlockingUserId] = useState<string | null>(null)

  const elapsedGameHours = useLiveGameHours(
    data?.campaign?.worldMeta?.totalElapsedGameHours ?? 0,
    data?.campaign?.timeScaleHoursPerRealHour
  )

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    loadCampaign()
    loadBlocks()

    // Dedicated endpoint, not the main campaign GET: this page is the "I
    // came back and looked" checkpoint. The story page reloads via this
    // same GET constantly on Pusher events and would reset the away-window
    // before a returning player ever saw it.
    authenticatedFetch(`/api/campaigns/${campaignId}/away-recap`)
      .then(res => (res.ok ? res.json() : null))
      .then(json => {
        setAwayRecap(json?.recap ?? null)
        setAwayJournal(json?.journal ?? null)

        // #505: the GET no longer advances the checkpoint — it is a safe
        // method again. Acknowledging is a separate POST, sent only once
        // the recap is actually in state and about to render, so a
        // response lost in flight or a tab closed mid-load no longer
        // consumes an absence the player never saw.
        //
        // The server returns a null checkpoint when there was nothing to
        // show, which is #396's rule: an empty recap must not reset the
        // window a returning player is waiting to accumulate.
        if (!json?.checkpoint) return
        void authenticatedFetch(`/api/campaigns/${campaignId}/away-recap`, {
          method: 'POST',
          body: JSON.stringify({ checkpoint: json.checkpoint }),
        }).catch(() => {
          // Best effort. A failed acknowledgement leaves the checkpoint
          // where it was, so the next visit shows the same recap again —
          // the safe direction to fail in.
        })
      })
      .catch(() => {})
  }, [campaignId])

  const loadBlocks = async () => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/block`)
      if (response.ok) {
        const json = await response.json()
        setBlockedUserIds(json.blockedUserIds || [])
      }
    } catch {
      // Non-critical — the block toggle just won't reflect current state.
    }
  }

  const toggleBlock = async (targetUserId: string) => {
    setBlockingUserId(targetUserId)
    const isBlocked = blockedUserIds.includes(targetUserId)
    try {
      const response = await authenticatedFetch(
        isBlocked
          ? `/api/campaigns/${campaignId}/block?blockedUserId=${targetUserId}`
          : `/api/campaigns/${campaignId}/block`,
        isBlocked
          ? { method: 'DELETE' }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ blockedUserId: targetUserId }),
            }
      )
      if (response.ok) {
        setBlockedUserIds(prev =>
          isBlocked ? prev.filter(id => id !== targetUserId) : [...prev, targetUserId]
        )
      }
    } finally {
      setBlockingUserId(null)
    }
  }

  const loadCampaign = async () => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}`)
      if (!response.ok) throw new Error('Failed to load campaign')

      const campaignData = await response.json()
      setData(campaignData)
      setLastCampaignId(campaignId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load campaign')
    } finally {
      setLoading(false)
    }
  }

  // While the world is being seeded from canon lore (creation-time
  // import + auto-reseed), play is locked server-side — poll until the
  // banner can come down. The poll itself drives the server's stale-flag
  // self-heal and stuck-import recovery.
  const worldSeeding = Boolean((data as any)?.campaign?.pendingWorldSeed)
  useEffect(() => {
    if (!worldSeeding) return
    const interval = setInterval(loadCampaign, 8000)
    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worldSeeding, campaignId])

  const handleDeleteCharacter = async (characterId: string) => {
    setDeleteError('')
    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/characters/${characterId}`,
        { method: 'DELETE' }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to delete character')
      }

      // Refresh campaign data
      await loadCampaign()
      setDeletingCharacterId(null)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete character')
    }
  }

  const loadMaps = async () => {
    setMapsLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/maps`)
      if (response.ok) {
        const data = await response.json()
        setMaps(data.maps || [])
      }
    } catch (err) {
      console.error('Failed to load maps:', err)
    } finally {
      setMapsLoading(false)
    }
  }

  // Load maps when switching to maps tab
  useEffect(() => {
    if (activeTab === 'maps') {
      loadMaps()
    } else if (activeTab === 'progression') {
      loadCampaignLogs()
    }
  }, [activeTab])

  const loadCampaignLogs = async () => {
    setLogsLoading(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/logs`)
      if (response.ok) {
        const data = await response.json()
        setCampaignLogs(data.logs || [])
        setLogsHasMore(!!data.hasMore)
        setLogsSceneCount(data.sceneCount || 0)
      }
    } catch (err) {
      console.error('Failed to load campaign logs:', err)
    } finally {
      setLogsLoading(false)
    }
  }

  // #234: fetches the page of Story Log entries just older than whatever's
  // currently loaded (cursor = the oldest loaded entry's id) and prepends
  // them — the log renders oldest-first, so "earlier" entries belong above
  // what's already on screen.
  const loadEarlierLogs = async () => {
    const oldestLoaded = campaignLogs[0]
    if (!oldestLoaded || loadingEarlierLogs) return
    setLoadingEarlierLogs(true)
    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/logs?before=${encodeURIComponent(oldestLoaded.id)}`
      )
      if (response.ok) {
        const data = await response.json()
        setCampaignLogs(prev => [...(data.logs || []), ...prev])
        setLogsHasMore(!!data.hasMore)
      }
    } catch (err) {
      console.error('Failed to load earlier campaign logs:', err)
    } finally {
      setLoadingEarlierLogs(false)
    }
  }

  const handleRegenerateLogs = async () => {
    setRegeneratingLogs(true)
    setRegenerateLogsResult('')
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/logs/regenerate`, {
        method: 'POST'
      })
      const result = await response.json()
      if (response.ok) {
        setRegenerateLogsResult(
          (result.consolidated > 0 ? `Merged ${result.consolidated} duplicate ${result.consolidated === 1 ? 'entry' : 'entries'}. ` : '') +
          `Regenerated ${result.regenerated} ${result.regenerated === 1 ? 'entry' : 'entries'}` +
          (result.failed > 0 ? `, ${result.failed} failed` : '') +
          (result.remaining > 0 ? ` — ${result.remaining} more left, run again to continue` : '')
        )
        await loadCampaignLogs()
      } else {
        setRegenerateLogsResult(result.error || 'Failed to regenerate entries')
      }
    } catch (err) {
      setRegenerateLogsResult('Failed to regenerate entries')
    } finally {
      setRegeneratingLogs(false)
    }
  }

  if (loading) {
    return (
      <TavernPage>
        <TavernHeader backHref="/campaigns" title="Loading…" campaignId={campaignId} minimalHeaderAtDesktop />
        <main className={`flex justify-center max-w-6xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16`}>
          <div className="h-16 w-16 animate-spin rounded-full border-b-2 border-myth-accent" />
        </main>
      </TavernPage>
    )
  }

  if (error || !data) {
    return (
      <TavernPage>
        <TavernHeader backHref="/campaigns" title="Campaign" campaignId={campaignId} />
        <main className={`max-w-2xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16`}>
          <div className="rounded-lg border border-myth-border bg-myth-surface p-6">
            <p className="text-myth-danger">{error || 'Campaign not found'}</p>
            <Link href="/campaigns" className="mt-4 inline-block text-myth-ink-muted hover:text-myth-ink hover:underline">
              Back to campaigns
            </Link>
          </div>
        </main>
      </TavernPage>
    )
  }

  const { campaign, userRole } = data
  const currentUser = getUser()
  const userCharacters = campaign.characters.filter(
    (c: any) => c.userId === currentUser?.id
  )

  // An admin's payload includes what the party has not found yet. The
  // overview shows the world as players know it, for everyone.
  const known = (rows: any[]) => rows.filter((row) => row.isDiscovered)
  const activeThreads = campaign.clocks.filter(
    (c: any) => !c.isHidden && !c.resolvedAt && c.maxTicks > 0 && c.currentTicks < c.maxTicks
  )
  const season = deriveSeason(elapsedGameHours, campaign.calendarConfig ?? null)
  const hero = (
    <CampaignHero
      campaignId={campaignId}
      title={campaign.title}
      description={campaign.description}
      universe={campaign.universe}
      turnNumber={campaign.worldMeta?.currentTurnNumber || 0}
      // Whole days only: the hour has its own World clock tile.
      inGameDate={formatInGameDate(Math.floor(elapsedGameHours / 24) * 24, campaign.calendarConfig ?? null).display}
      heroImageUrl={campaign.heroImageStatus === 'READY' ? campaign.heroImageUrl : null}
      heroImageStatus={campaign.heroImageStatus}
      isAdmin={userRole === 'ADMIN'}
      step={nextStep({ userId: currentUser?.id, party: campaign.characters.filter((c: any) => !c.away || c.userId === currentUser?.id), scenes: campaign.scenes })}
      onCreateCharacter={() => setShowCreateCharacter(true)}
    />
  )

  return (
    <TavernPage>
      <TavernHeader
        backHref="/campaigns"
        title={campaign.title}
        campaignId={campaignId}
        isAdmin={userRole === 'ADMIN'}
        minimalHeaderAtDesktop
        subrow={
          // lg:hidden — TavernSidebar already lists all five of these as
          // nav items, so this tab strip is redundant once the sidebar is
          // visible. Scoped to this file only: wiki/story pages' subrows
          // have no sidebar equivalent and must keep rendering at every
          // width (see TavernHeader's minimalHeaderAtDesktop doc comment).
          <Tabs
            aria-label="Campaign sections"
            value={activeTab}
            onChange={(key) => setActiveTab(key as any)}
            className="max-w-6xl mx-auto px-4 border-t border-b-0 border-myth-border pt-2 lg:hidden"
            items={[
              { key: 'overview', label: 'Overview', icon: Home },
              { key: 'progression', label: 'Story Log', icon: Scroll },
              { key: 'chat', label: 'Chat', icon: MessageSquare },
              { key: 'notes', label: 'Notes', icon: StickyNote },
              { key: 'maps', label: 'Map', icon: MapIcon },
            ]}
          />
        }
      />

      <main className={`max-w-6xl 2xl:max-w-[96rem] mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-28`}>
        {/* World-seeding lock: canon lore is still being imported and the
            world rebuilt from it — play opens when this clears. */}
        {worldSeeding && (
          <div className="mb-6 flex items-center gap-4 rounded-lg border border-myth-info/30 bg-myth-info/10 px-5 py-4">
            <Spinner className="h-8 w-8 flex-shrink-0" />
            <div>
              <p className="font-medium text-myth-ink">The world is being forged from your canon lore…</p>
              <p className="mt-0.5 text-sm text-myth-ink-muted">
                Importing and rebuilding factions, powers, and character archetypes from the source material.
                Characters and scenes unlock when it finishes — usually a few minutes for a whole wiki.
                This page updates automatically.
              </p>
            </div>
          </div>
        )}

        {activeTab !== 'overview' && <div className="mb-8">{hero}</div>}

      {/* Overview Tab.
          Source order is phone order, chosen by what a returning player
          needs first: what should I do (banner, objective) -> what is
          happening (World Today) -> how the world stands -> who's here.
          From xl: World Today becomes a rail beside the banner; the 1fr
          second row lets it run past the banner without stretching it. */}
      {activeTab === 'overview' && (
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem] xl:grid-rows-[auto_1fr]">
        <div className="min-w-0 space-y-6">
          {hero}
          {userRole === 'ADMIN' && !worldSeeding && <WorldUpdateCard campaignId={campaignId} quiet />}
          <CurrentObjective campaignId={campaignId} />
        </div>

        <div className="flex min-w-0 flex-col gap-6 sm:gap-8">
        <PhoneFold title="Your world at a glance">
        <WorldGlance
          campaignId={campaignId}
          counts={{
            npcs: known(campaign.npcs).length,
            factions: known(campaign.factions).length,
            locations: known(campaign.locations).length,
            threads: activeThreads.length,
          }}
          turnNumber={campaign.worldMeta?.currentTurnNumber || 0}
          elapsedGameHours={elapsedGameHours}
        />
        </PhoneFold>

        <PhoneFold title="Word from the world">
          <WorldChronicle narration={campaign.worldMeta?.chronicleNarration ?? null} />
        </PhoneFold>

        {/* World Timeline — offscreen world-turn fallout the player missed
            since they last opened this lobby, on the shared dotted rail so
            it reads as a sequence of turns rather than a run-on paragraph.
            Not persisted as dismissed (it naturally won't reappear once
            lastViewedAt advances past these events).

            The mockup shows this and a separate "Recent Events" list, but
            both are the same TimelineEvent feed — rendering it twice would
            be two views of one thing rather than two things. */}
        {awayRecap && awayRecap.events.length > 0 && (
          <PhoneFold title="While you were away">
          <div className="space-y-3">
            <SectionHeader as="h2" className="hidden sm:flex" title="World Timeline" description={`While you were away (${awayRecap.awayLabel})`} />
            <Timeline>
              {awayRecap.events.slice(0, RECENT_EVENT_LIMIT).map((e, i, shown) => (
                <TimelineItem
                  key={e.id}
                  isLast={i === shown.length - 1}
                  tone={i === 0 ? 'accent' : 'muted'}
                >
                  <p className="text-sm font-medium text-myth-ink">{e.title}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-myth-ink-muted">{e.summary}</p>
                </TimelineItem>
              ))}
            </Timeline>
            <Link
              href={`/campaigns/${campaignId}?tab=progression`}
              className="inline-flex min-h-[44px] items-center text-sm text-myth-ink-faint hover:text-myth-ink hover:underline"
            >
              {awayRecap.events.length > RECENT_EVENT_LIMIT
                ? `See all ${awayRecap.events.length} in the story log`
                : 'See everything that\u2019s happened'}
            </Link>
          </div>
          </PhoneFold>
        )}

        {/* #396: what the narrated feed structurally cannot carry. Grouped
            by category rather than listed flat, because the point of the
            coverage-first selection is that the player can see WHICH KINDS
            of thing moved — a flat list of twelve lines would bury that. */}
        {awayJournal && awayJournal.entries.length > 0 && (
          <PhoneFold title="What changed">
          <div className="space-y-3">
            <SectionHeader
              as="h2"
              title="What Changed"
              description={
                awayJournal.turnRange
                  ? `${awayJournal.totalEvents} recorded changes across world turns ${awayJournal.turnRange.from}\u2013${awayJournal.turnRange.to}`
                  : 'Recorded changes since your last visit'
              }
            />
            <div className="space-y-4">
              {Array.from(new Set(awayJournal.entries.map((e) => e.category))).map((category) => {
                const inCategory = awayJournal.entries.filter((e) => e.category === category)
                return (
                  <div key={category}>
                    <p className="text-xs font-semibold uppercase tracking-wide text-myth-ink-faint">
                      {inCategory[0].categoryLabel}
                    </p>
                    <ul className="mt-1 space-y-1">
                      {inCategory.map((entry) => (
                        <li key={entry.id} className="text-sm leading-relaxed text-myth-ink-muted">
                          {entry.line}
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
            </div>
            {/* #522: "What Changed" above is bounded to this absence and
                capped at twelve. The chronicle is the same record without
                either bound, for a reader who wants to page back. */}
            <Link
              href={`/campaigns/${campaignId}/chronicle`}
              className="inline-flex min-h-[44px] items-center text-sm text-myth-ink-faint hover:text-myth-ink hover:underline"
            >
              Read the whole chronicle
            </Link>
          </div>
          </PhoneFold>
        )}

        <div className="order-first grid grid-cols-1 gap-6 sm:order-none lg:grid-cols-3">
          <div className="lg:col-span-2">
            <CharacterRoster
              characters={campaign.characters}
              currentUserId={currentUser?.id}
              campaignId={campaignId}
              activePlayerCount={campaign.memberships.length}
              harmTheme={campaign.harmTheme}
              onCreateCharacter={() => setShowCreateCharacter(true)}
              onDeleteCharacter={(characterId) => setDeletingCharacterId(characterId)}
            />
            <DeletedCharacters
              campaignId={campaignId}
              roster={campaign.characters.map((c: { id: string }) => c.id).join()}
              onBack={loadCampaign}
            />
          </div>
          <div>
            <PlayersPanel
              memberships={campaign.memberships}
              characters={campaign.characters}
              currentUserId={currentUser?.id}
              blockedUserIds={blockedUserIds}
              blockingUserId={blockingUserId}
              onToggleBlock={toggleBlock}
              isAdmin={userRole === 'ADMIN'}
              onInvite={() => setShowInviteModal(true)}
            />
          </div>
        </div>

        <p className="hidden pt-2 text-center sm:block text-sm italic text-myth-ink-faint">
          The world does not wait. It lives, it breathes, it remembers.
        </p>
        </div>

        <PhoneFold title="The world today" className="min-w-0 self-start xl:col-start-2 xl:row-span-2 xl:row-start-1">
          <WorldToday
            campaignId={campaignId}
            events={campaign.timeline}
            glance={(campaign.worldMeta?.chronicleGlance as ChronicleGlance | null) ?? null}
            threads={activeThreads}
            moment={`${season.charAt(0).toUpperCase()}${season.slice(1)} ${timeOfDayFromHours(elapsedGameHours)}`}
          />
        </PhoneFold>
      </div>
      )}

      {/* Progression/Story Log Tab */}
      {activeTab === 'progression' && data && (
        <div className="mx-auto max-w-6xl">
          <SectionHeader
            title="Campaign Story Log"
            description="A chronicle of your adventure, updated after each scene"
            action={
              userRole === 'ADMIN' && campaignLogs.length > 0 ? (
                <div className="flex flex-col items-end gap-1">
                  <Button
                    variant="secondary" size="sm"
                    onClick={handleRegenerateLogs}
                    disabled={regeneratingLogs}
                    title="Re-summarize existing entries with a fresh pass"
                  >
                    {regeneratingLogs ? 'Regenerating…' : 'Regenerate All'}
                  </Button>
                  {regenerateLogsResult && (
                    <p className="max-w-xs text-right text-xs text-myth-ink-faint">{regenerateLogsResult}</p>
                  )}
                </div>
              ) : undefined
            }
          />
          <div className="mt-6">
            {logsLoading ? (
              <div className="flex justify-center py-8">
                <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-myth-accent"></div>
              </div>
            ) : campaignLogs.length === 0 ? (
              <EmptyState
                title="No story entries yet"
                description="The story log will be automatically updated as scenes are resolved."
              />
            ) : (
              <>
                {/* Timeline Bar - MILESTONE_INTERVAL must match
                    CAMPAIGN_MILESTONE_INTERVAL in lib/game/campaignMilestone.ts,
                    which is what actually generates a "milestone" Story Log
                    entry + notifies the party every N scenes. Only counts
                    entryType 'scene' rows, so a milestone entry itself
                    (entryType 'milestone') doesn't inflate the count it's
                    measured against.
                    #234: sourced from logsSceneCount (a real campaign-wide
                    count from the server), not campaignLogs.filter(...).length
                    — campaignLogs is now just whatever page(s) happen to be
                    loaded, which would silently undercount once pagination
                    made "all logs are always loaded" no longer true. */}
                {(() => {
                  const MILESTONE_INTERVAL = 20
                  const sceneCount = logsSceneCount
                  const nextMilestone = Math.ceil((sceneCount + 1) / MILESTONE_INTERVAL) * MILESTONE_INTERVAL
                  const cycleProgress = (sceneCount % MILESTONE_INTERVAL) / MILESTONE_INTERVAL * 100
                  return (
                    <div className="mb-8 rounded-md border border-myth-border bg-myth-surface-sunken p-4">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-sm font-medium text-myth-ink-muted">Campaign Progress</span>
                        <span className="font-mono text-sm text-myth-ink-faint">
                          Turn {campaignLogs[campaignLogs.length - 1]?.turnNumber || 0}
                        </span>
                      </div>
                      <div className="relative h-1.5 overflow-hidden rounded-full bg-myth-border">
                        <div
                          className="absolute left-0 top-0 h-full bg-myth-accent transition-all"
                          style={{ width: `${cycleProgress}%` }}
                        />
                      </div>
                      <div className="mt-2 flex justify-between text-xs text-myth-ink-faint">
                        <span>{sceneCount} scenes completed</span>
                        <span>Milestone at {nextMilestone} scenes</span>
                      </div>
                    </div>
                  )
                })()}

                {/* #234: only the most recent page of entries loads by
                    default — this pulls in the next-older page, prepended
                    above whatever's already showing, matching the log's
                    own oldest-first reading order. */}
                {logsHasMore && (
                  <div className="mb-4 flex justify-center">
                    <Button
                      variant="secondary" size="sm"
                      onClick={loadEarlierLogs}
                      disabled={loadingEarlierLogs}
                    >
                      {loadingEarlierLogs ? 'Loading…' : 'Load earlier entries'}
                    </Button>
                  </div>
                )}

                {/* Log Entries — flowing/divided, not individually boxed: this
                    is narrative content meant to be read, not a list of
                    actionable rows (see docs/design-system.md). */}
                <div className="divide-y divide-myth-border">
                  {campaignLogs.map((log: any) => (
                    <div key={log.id} className="py-4 first:pt-0">
                      {/* Header */}
                      <div className="mb-3 flex items-start justify-between">
                        <div className="flex-1">
                          <div className="mb-1 flex items-center gap-2">
                            <span className="font-mono text-xs text-myth-ink-muted">Turn {log.turnNumber}</span>
                            {log.entryType !== 'scene' && (
                              <span className="rounded bg-myth-ink/5 px-2 py-0.5 text-xs text-myth-ink-muted">
                                {log.entryType}
                              </span>
                            )}
                          </div>
                          <h3 className="font-display text-lg font-semibold text-myth-ink">{log.title}</h3>
                          {log.inGameDate && (
                            <p className="mt-1 text-xs text-myth-ink-faint">
                              {log.inGameDate}
                              {log.duration && ` • Duration: ${log.duration}`}
                            </p>
                          )}
                        </div>
                        <span className="text-xs text-myth-ink-faint">
                          {new Date(log.createdAt).toLocaleDateString()}
                        </span>
                      </div>

                      {/* Summary */}
                      <p className="mb-3 whitespace-pre-wrap text-myth-ink-muted">{log.summary}</p>

                      {/* Highlights */}
                      {log.highlights && log.highlights.length > 0 && (
                        <div className="mt-3 border-t border-myth-border pt-3">
                          <h4 className="mb-2 text-xs font-medium text-myth-ink-muted">Key Moments:</h4>
                          <ul className="space-y-1">
                            {log.highlights.map((highlight: string, i: number) => (
                              <li key={i} className="flex items-start gap-2 text-sm text-myth-ink-muted">
                                <span className="mt-1 text-myth-ink-faint">•</span>
                                <span>{highlight}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Chat Tab - Phase 8 Communication */}
      {activeTab === 'chat' && data && (
        <div className="max-w-6xl mx-auto">
          <ChatPanel
            campaignId={campaignId}
            currentUserId={getUser()?.id || ''}
            currentUserName={playerName(getUser())}
            userCharacters={data.campaign.characters}
            sceneId={''}
          />
        </div>
      )}

      {/* Notes Tab - Phase 8 Communication */}
      {activeTab === 'notes' && data && (
        <div className="max-w-6xl mx-auto">
          <NotesPanel
            campaignId={campaignId}
            currentUserId={getUser()?.id || ''}
            characters={data.campaign.characters}
            npcs={data.campaign.npcs || []}
            factions={data.campaign.factions || []}
            scenes={data.campaign.scenes || []}
          />
        </div>
      )}

      {/* Maps Tab */}
      {activeTab === 'maps' && data && (
        <div className="mx-auto max-w-6xl">
          <WorldMap campaignId={campaignId} />
          <SectionHeader
            className="mt-10"
            title="Scene Maps"
            action={
              // Any player can create maps — shared table content, not a
              // GM power (there is no human GM in this product).
              <Button
                variant="ghost" size="sm" className="-mr-3"
                onClick={() => setShowCreateMap(true)}
              >
                + Create Map
              </Button>
            }
          />
          <div className="mt-6">
            {/* Create Map Form */}
            {showCreateMap && (
              <div className="mb-4 rounded-md border border-myth-border bg-myth-surface-sunken p-4">
                <h3 className="mb-3 font-medium text-myth-ink">Create New Map</h3>
                <form onSubmit={async (e) => {
                  e.preventDefault()
                  if (!newMapName.trim()) return

                  setCreatingMap(true)
                  try {
                    const response = await authenticatedFetch(`/api/campaigns/${campaignId}/maps`, {
                      method: 'POST',
                      body: JSON.stringify({
                        name: newMapName,
                        description: newMapDescription,
                        width: 800,
                        height: 600,
                        gridSize: 40
                      })
                    })

                    if (!response.ok) {
                      const data = await response.json()
                      throw new Error(data.error || 'Failed to create map')
                    }

                    setNewMapName('')
                    setNewMapDescription('')
                    setShowCreateMap(false)
                    // Reload maps
                    loadMaps()
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to create map')
                  } finally {
                    setCreatingMap(false)
                  }
                }}>
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-sm text-myth-ink-muted">Map Name</label>
                      <Input
                        type="text"
                        value={newMapName}
                        onChange={(e) => setNewMapName(e.target.value)}
                        placeholder="e.g., Tavern Floor Plan, Dungeon Level 1"
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm text-myth-ink-muted">Description</label>
                      <Textarea
                        value={newMapDescription}
                        onChange={(e) => setNewMapDescription(e.target.value)}
                        rows={2}
                        placeholder="Optional description"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="primary"
                        type="submit"
                        disabled={creatingMap || !newMapName.trim()}
                      >
                        {creatingMap ? 'Creating...' : 'Create Map'}
                      </Button>
                      <Button
                        variant="secondary"
                        type="button"
                        onClick={() => {
                          setShowCreateMap(false)
                          setNewMapName('')
                          setNewMapDescription('')
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                </form>
              </div>
            )}

            {/* Maps List */}
            {mapsLoading ? (
              <div className="flex justify-center py-8">
                <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-myth-accent"></div>
              </div>
            ) : maps.length === 0 ? (
              <EmptyState
                title="No scene maps yet"
                description="A scene map shows one place up close, and who is standing where."
                action={{ label: 'Create Map', onClick: () => setShowCreateMap(true) }}
              />
            ) : (
              <div className="space-y-4">
                {maps.map((map: any) => (
                  <div key={map.id} className="rounded-md border border-myth-border p-4">
                    <div className="mb-4 flex items-start justify-between">
                      <div>
                        <div className="mb-1 flex items-center gap-2">
                          <h3 className="font-medium text-myth-ink">{map.name}</h3>
                          {map.isActive && (
                            <span className="rounded bg-myth-good/10 px-2 py-0.5 text-xs text-myth-good">Active</span>
                          )}
                        </div>
                        {map.description && <p className="text-sm text-myth-ink-muted">{map.description}</p>}
                        <div className="mt-2 flex items-center gap-4 font-mono text-xs text-myth-ink-faint">
                          <span>{map.tokens?.length || 0} tokens</span>
                          <span>{map.zones?.length || 0} zones</span>
                          <span>{map.width}×{map.height}</span>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        {userRole === 'ADMIN' && !map.isActive && (
                          <Button
                            variant="secondary" size="sm"
                            onClick={async () => {
                              try {
                                const response = await authenticatedFetch(
                                  `/api/campaigns/${campaignId}/maps/active`,
                                  {
                                    method: 'PUT',
                                    body: JSON.stringify({ mapId: map.id })
                                  }
                                )
                                if (response.ok) {
                                  loadMaps()
                                }
                              } catch (err) {
                                console.error('Failed to set active map:', err)
                              }
                            }}
                          >
                            Set Active
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Map Preview */}
                    <div className="overflow-hidden rounded-md border border-myth-border">
                      <PlayerMapViewer
                        map={map}
                        characterName={userCharacters[0]?.name || ''}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      </main>

      <TavernNav campaignId={campaignId} />

      {/* #496: a second NotificationPanel used to be mounted here with its
          own `showNotifications` state that nothing ever set true. It could
          not be opened from anywhere, but being mounted it still ran its
          effects — a Pusher subscription and a notifications fetch on every
          lobby visit, for a panel no one could see.

          The reachable one lives in TavernHeader (the bell), which this page
          already renders, so this was a duplicate as well as a dead one. */}

      {/* Character Creation Modal */}
      {showCreateCharacter && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-2 sm:p-4">
          <div className="my-auto max-h-[95vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-myth-border bg-myth-surface-raised p-4 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.16)] sm:max-h-[90vh] sm:p-6">
            <h2 className="mb-4 font-display text-xl font-semibold text-myth-ink sm:text-2xl">
              {characterMode === 'quick' ? 'Who are you?' : 'Create New Character'}
            </h2>
            {/* #508: the quick path first, the full wizard one click away.
                Three of the six campaigns strangers started never got a
                character at all, and six tabs before a first scene is the
                most likely reason. QuickStartCharacterForm hands over by
                itself when no archetype carries stats, so a campaign whose
                generation produced nothing usable never sees an empty
                chooser. */}
            {characterMode === 'quick' ? (
              <QuickStartCharacterForm
                campaignId={campaignId}
                onSuccess={() => {
                  setShowCreateCharacter(false)
                  loadCampaign()
                }}
                onCancel={() => setShowCreateCharacter(false)}
                onWantsFullForm={() => setCharacterMode('full')}
                onUnavailable={() => setCharacterMode('full')}
              />
            ) : (
              <EnhancedCreateCharacterForm
                campaignId={campaignId}
                statLabels={campaign.statLabels}
                advancementTrack={campaign.advancementTrack}
                onSuccess={() => {
                  setShowCreateCharacter(false)
                  // Refresh characters list after creating a new one
                  loadCampaign()
                }}
                onCancel={() => setShowCreateCharacter(false)}
              />
            )}
          </div>
        </div>
      )}

      {/* Delete Character Confirmation Modal */}
      {deletingCharacterId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-lg border border-myth-border bg-myth-surface-raised p-4 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.16)] sm:p-6">
            <h2 className="mb-4 font-display text-xl font-semibold text-myth-ink sm:text-2xl">Delete Character?</h2>
            <p className="mb-6 text-sm text-myth-ink-muted sm:text-base">
              They leave the story at once, with everything that is theirs. You can bring them back
              from this page for 30 days. After that they are gone for good.
            </p>
            {deleteError && (
              <div className="mb-4 rounded-md border border-myth-danger/30 bg-myth-danger/10 px-4 py-3 text-sm text-myth-danger">
                {deleteError}
              </div>
            )}
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button
                variant="secondary" fullWidth
                onClick={() => {
                  setDeletingCharacterId(null)
                  setDeleteError('')
                }}
              >
                Cancel
              </Button>
              <Button
                variant="danger" fullWidth
                onClick={() => handleDeleteCharacter(deletingCharacterId)}
              >
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Invite Modal */}
      <InviteModal
        campaignId={campaignId}
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
      />
    </TavernPage>
  )
}
