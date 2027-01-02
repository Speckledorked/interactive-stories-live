// src/app/campaigns/[id]/story/page.tsx
// Main story view - where the game happens!

'use client'

import { useState } from 'react'
import type { StoryScene } from '@/lib/game/activeScene'
import Link from 'next/link'
import { PaymentNotice } from '@/components/PaymentNotice'
import { TopUpPicker } from '@/components/TopUpPicker'
import { truncateWithEllipsis } from '@/lib/format'
import { acceptsPlayerActions } from '@/lib/game/sceneLifecycle'
import AILoadingState from '@/components/scene/AILoadingState'
import SceneMoodTag, { detectSceneMood } from '@/components/scene/SceneMoodTag'
import AITransparencyPanel from '@/components/scene/AITransparencyPanel'
import CharacterSnapshotModal from '@/components/character/CharacterSnapshotModal'
import KeyboardShortcutsModal from '@/components/KeyboardShortcutsModal'
import SimpleXCard from '@/components/safety/SimpleXCard'
import ReportContentModal from '@/components/safety/ReportContentModal'
import { PhoneFold } from '@/components/ui/phone-fold'
import { CharacterSelectorPanel } from '@/components/scene/CharacterSelectorPanel'
import { TurnOrderPanel } from '@/components/scene/TurnOrderPanel'
import { MapViewerPanel } from '@/components/scene/MapViewerPanel'
import { WorldMapPanel } from '@/components/scene/WorldMapPanel'
import { DiceTray } from '@/components/scene/DiceTray'
import { SceneChatPanel } from '@/components/scene/SceneChatPanel'
import { ActiveClocksPanel } from '@/components/scene/ActiveClocksPanel'
import { WorldPulsePanel } from '@/components/scene/WorldPulsePanel'
import { RecentTimelinePanel } from '@/components/scene/RecentTimelinePanel'
import { BookOpen, ChevronRight, Eye, Home, Hourglass, Keyboard, Lock, Map as MapIcon, MessageSquare, Pause, Scroll, Search, Settings as SettingsIcon, StickyNote, X } from 'lucide-react'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { SubNavTabs } from '@/components/ui/SubNavTabs'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Spinner } from '@/components/ui/spinner'
import { IconButton } from '@/components/ui/icon-button'
import { buildActionSuggestions, type ActionSuggestion } from '@/lib/game/actionSuggestions'
import { Badge } from '@/components/ui/badge'
import { Timeline, TimelineItem } from '@/components/ui/timeline'
import { UI_ICONS } from '@/lib/ui/icons'
import { HEADER_OFFSET_SUBROW } from '@/components/tavern/headerOffset'
import { TOUCH_HEIGHT } from '@/components/ui/styles'
import { canParticipateInScene, roster, inWords, isAble, stillToAct, whereEverybodyIs, type PartyMember } from '@/lib/game/party'
import { useStory } from '@/components/story/useStory'
import { useStoryActions } from '@/components/story/useStoryActions'
import { useStoryLive } from '@/components/story/useStoryLive'

// Tab label for a concurrent scene — the characters actually in it reads
// better than a bare scene number when the party's split across several
// scenes at once. Falls back to the scene number for an open scene with
// no recorded participants yet (nobody's acted in it).
function sceneTabLabel(scene: StoryScene, characters: PartyMember[]): string {
  const characterIds = roster(scene).characterIds
  if (characterIds && characterIds.length > 0) {
    const names = characterIds
      .map(id => characters.find((c) => c.id === id)?.name)
      .filter(Boolean)
    if (names.length > 0) return names.join(', ')
  }
  return `Scene ${scene.sceneNumber}`
}

// Matches the mockup's 0 / 600 counter. A cap is the point: an action
// is one beat, and an unbounded field invites a paragraph the GM then
// has to compress anyway.
const ACTION_MAX_LENGTH = 600

const SUGGESTION_ICONS: Record<ActionSuggestion['kind'], React.ComponentType<{ className?: string }>> = {
  dialogue: MessageSquare,
  investigate: Search,
  observe: Eye,
}

export default function StoryPage() {
  const story = useStory()
  useStoryLive(story)
  const {
    campaignId, campaign, activeScenes, resolvedScenes, userCharacters, selectedCharacterId,
    setSelectedCharacterId, loading, error, success, activeMap, sceneWorldStateChanges, sceneImageUrls,
    generatingImageFor, imageGenError, sceneOutcomeAdherence, sceneMoveVariety, setActiveSceneId,
    sceneTurnInfo, resolvingMessage, turnSaved, user, isAdmin, availableScenes, currentScene, party, free,
    placeGroups, shownRolls, showDiceTray,
  } = story
  const {
    actionText, setActionText, submitting, askGmText, setAskGmText, askingGm, askGmError, resolving,
    startingScene, endingScene, regeneratingSceneId, deletingSceneId, showKeyboardShortcuts,
    setShowKeyboardShortcuts, enablingTurnOrder, endingTurnOrder, showSceneOptions, setShowSceneOptions,
    selectedSceneCharacters, setSelectedSceneCharacters, showInsufficientFunds, setShowInsufficientFunds,
    insufficientFundsDetails, handleEnableTurnOrder, handleEndTurnOrder, handleSubmitAction, handleAskGm,
    handleResolveScene, handleStartSplitPartyScenes, handleContinueStory, handleCharacterFocusedScene,
    toggleCharacterSelection, handleEndScene, handleGenerateSceneImage, handleResetScene,
    handleRegenerateScene, handleDeleteScene, handleResumeScene,
  } = useStoryActions(story)

  const [showEarlier, setShowEarlier] = useState<Record<string, boolean>>({})
  const [showAskGm, setShowAskGm] = useState<Record<string, boolean>>({})
  const [expandedActions, setExpandedActions] = useState<Record<string, boolean>>({})
  // Per-scene, per-exchange collapse overrides for a scene's resolution
  // history. Absent = default (only the most recent exchange starts
  // expanded) — see isExchangeExpanded below. Keeping this as sparse
  // overrides rather than a full map means a brand-new exchange always
  // defaults correctly without this state needing to be seeded anywhere.
  const [expandedExchanges, setExpandedExchanges] = useState<Record<string, Record<number, boolean>>>({})
  const [showCharacterSnapshot, setShowCharacterSnapshot] = useState(false)
  const [expandedTransparency, setExpandedTransparency] = useState<Record<string, boolean>>({})

  if (loading) {
    return (
      <TavernPage>
        <TavernHeader backHref={`/campaigns/${campaignId}`} title="Loading…" campaignId={campaignId} />
        <main className={`max-w-7xl mx-auto px-4 ${HEADER_OFFSET_SUBROW} pb-16 flex justify-center items-center min-h-[60vh]`}>
          <AILoadingState type="scene" />
        </main>
      </TavernPage>
    )
  }

  const selectedCharacter = userCharacters.find(c => c.id === selectedCharacterId)

  // Helper to check if user has already submitted action in the current exchange
  const hasUserSubmitted = (scene: StoryScene) => {
    // currentExchange is 0 on a scene's first-ever exchange — `|| 1` here
    // would coerce that real 0 into 1 and could wrongly match a stale
    // action, permanently showing "already submitted" (see the matching
    // fix in exchange-manager.ts).
    const currentExchange = scene.currentExchange ?? 0
    return scene.playerActions?.some((action) =>
      action.userId === user?.id &&
      action.characterId === selectedCharacterId &&
      action.exchangeNumber === currentExchange
    )
  }

  const getCurrentStageText = (scene: StoryScene) => {
    // Only show intro text here - resolutions are displayed in the dedicated resolutions section
    return scene.sceneIntroText
  }

  const storyTabs = [
    { key: 'overview', label: 'Overview', icon: Home, href: `/campaigns/${campaignId}` },
    { key: 'story', label: 'Story', icon: Scroll, href: null },
    { key: 'story-log', label: 'Story Log', icon: Scroll, href: `/campaigns/${campaignId}/story-log` },
    { key: 'notes', label: 'Notes', icon: StickyNote, href: `/campaigns/${campaignId}?tab=notes` },
    { key: 'maps', label: 'Map', icon: MapIcon, href: `/campaigns/${campaignId}?tab=maps` },
    { key: 'chat', label: 'Chat', icon: MessageSquare, href: `/campaigns/${campaignId}?tab=chat` },
    ...(isAdmin ? [{ key: 'admin', label: 'Admin', icon: SettingsIcon, href: `/campaigns/${campaignId}/admin` }] : []),
  ]

  const characterPanel = (
    <CharacterSelectorPanel
      userCharacters={userCharacters}
      selectedCharacterId={selectedCharacterId}
      onSelectCharacter={setSelectedCharacterId}
      selectedCharacter={selectedCharacter}
      onShowSnapshot={() => setShowCharacterSnapshot(true)}
      campaignId={campaignId}
    />
  )

  const turnOrderPanel = (
    <TurnOrderPanel
      currentScene={currentScene}
      sceneTurnInfo={sceneTurnInfo}
      campaignId={campaignId}
      currentUserId={user?.id || ''}
      isHost={isAdmin}
      onEndTurnOrder={handleEndTurnOrder}
      endingTurnOrder={endingTurnOrder}
      onEnableTurnOrder={handleEnableTurnOrder}
      enablingTurnOrder={enablingTurnOrder}
    />
  )

  return (
    <TavernPage>
      <TavernHeader
        backHref={`/campaigns/${campaignId}`}
        title={campaign?.title || 'Story'}
        campaignId={campaignId}
        isAdmin={isAdmin}
        subrow={
          // Stacked below sm:. Side by side, the flex-shrink-0 safety
          // cluster took 208px of a 390px viewport and left the tab strip
          // 72px of visible width against 633px of content — six tabs in a
          // window barely wider than one of them. The header measures and
          // publishes its own height (see TavernHeader), so the extra row
          // costs nothing in page offset.
          <div className="max-w-7xl mx-auto px-4 flex items-center justify-between gap-3 border-t border-myth-border pt-2 pb-0">
            <nav className="flex min-w-0 flex-1 items-center gap-2 scroll-row text-sm">
              <SubNavTabs tabs={storyTabs} activeKey="story" itemClassName="whitespace-nowrap flex-shrink-0" />
            </nav>
            <div className="flex items-center gap-2 flex-shrink-0 pb-1.5">
              <SimpleXCard campaignId={campaignId} sceneId={currentScene?.id} />
              {/* A phone has room for one beside the tabs; Report is at the
                  foot of the page there. */}
              <div className="hidden items-center gap-2 sm:flex">
                <ReportContentModal campaignId={campaignId} />
                <IconButton
                  icon={Keyboard}
                  label="Keyboard shortcuts"
                  size="sm"
                  onClick={() => setShowKeyboardShortcuts(true)}
                />
              </div>
            </div>
          </div>
        }
      />

      <main className={`max-w-7xl mx-auto px-3 sm:px-4 ${HEADER_OFFSET_SUBROW} pb-28`}>
        <PaymentNotice />
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 lg:gap-6">
        {/* Main Story Column */}
        <div className="lg:col-span-3 space-y-4 lg:space-y-6">
          {/* Status Messages */}
          {error && (
            <div className="bg-myth-danger/10 border border-myth-danger/30 text-myth-danger px-4 py-3 rounded-lg">
              {error}
            </div>
          )}
          {success && (
            <div className="bg-myth-good/10 border border-myth-good/30 text-myth-good px-4 py-3 rounded-lg">
              {success}
            </div>
          )}
          {turnSaved && !resolvingMessage && (
            <div role="status" className="bg-myth-info/10 border border-myth-info/30 text-myth-info px-4 py-3 rounded-lg">
              MythOS is resting. Your turn is saved and gets its reply once MythOS is back. You can close this and come back later.
            </div>
          )}
          {resolvingMessage && (
            <div className="bg-myth-info/10 border border-myth-info/30 text-myth-info px-4 py-3 rounded-lg flex items-center gap-3">
              <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-myth-info/40"></div>
              <span>{resolvingMessage}</span>
            </div>
          )}

          {/* The party is apart. Shown to every player, whoever they have
              selected: anyone can start scenes. Not before the first scene,
              which is what brings them together. */}
          {placeGroups.length >= 2 && resolvedScenes.length > 0 && (
            <div className="border-l-2 border-myth-border-strong py-1 pl-4">
              <p className="text-sm italic text-myth-ink-muted">
                {whereEverybodyIs(placeGroups, campaign?.locations ?? [], user?.id)}
              </p>
              <button
                type="button"
                onClick={handleStartSplitPartyScenes}
                disabled={startingScene}
                className={`${TOUCH_HEIGHT} text-sm text-myth-accent underline-offset-4 hover:underline disabled:opacity-50`}
              >
                {startingScene ? 'Opening the scenes…' : 'Follow each of them in a scene of their own'}
              </button>
            </div>
          )}

          {/* Scene switcher — genuinely concurrent scenes (a split party)
              get tabs instead of being stacked one after another in the
              same scroll; picking one scopes the action box, chat, map,
              and turn tracker below to just that scene. */}
          {availableScenes.length > 1 && (
            <div className="flex gap-2 scroll-row pb-1">
              {availableScenes.map(scene => (
                <button
                  key={scene.id}
                  onClick={() => setActiveSceneId(scene.id)}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors touch-manipulation ${
                    currentScene?.id === scene.id
                      ? 'bg-myth-accent/10 border-myth-accent text-myth-ink'
                      : 'bg-myth-surface-sunken border-myth-border text-myth-ink-faint hover:text-myth-ink-muted'
                  }`}
                >
                  {/* A scene this character can't act in reads as locked
                      rather than merely unselected — the difference used to
                      only show up after tapping into it. */}
                  {selectedCharacterId && !canParticipateInScene(scene, selectedCharacterId, availableScenes) && (
                    <Lock className="h-3.5 w-3.5 flex-shrink-0 opacity-60" />
                  )}
                  {sceneTabLabel(scene, party)}
                </button>
              ))}
            </div>
          )}

          {/* Nobody can act without somebody to act as, so that comes first. */}
          {campaign && userCharacters.length === 0 && characterPanel}

          {/* Active Scenes */}
          {availableScenes.length > 0 ? (
            (availableScenes.length > 1 && currentScene ? [currentScene] : availableScenes).map(scene => {
              const userHasSubmitted = hasUserSubmitted(scene)
              // Down. With anybody else able, the scene goes on without them;
              // with nobody able, they say what they think and it goes on.
              const isDown = !!selectedCharacter && !isAble(selectedCharacter)
              const sitsOut = isDown && !stillToAct({ ...scene, playerActions: [] }, party, activeScenes).some((c) => c.id === selectedCharacterId)
              const currentStageText = getCurrentStageText(scene)

              return (
                <div key={scene.id} className="space-y-4">
                  <div className="rounded-lg border border-myth-border/60 bg-myth-surface/40 p-4 sm:p-5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
                      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        <h2 className="font-display text-xl font-semibold text-myth-ink">
                          Scene {scene.sceneNumber}
                        </h2>
                        {campaign?.worldMeta?.currentInGameDate && (
                          <span className="font-mono text-xs text-myth-ink-faint">
                            {campaign.worldMeta.currentInGameDate}
                          </span>
                        )}
                        {/* Scene mood indicators */}
                        <div className="hidden gap-2 sm:flex">
                          {detectSceneMood(currentStageText).map((mood, idx) => (
                            <SceneMoodTag key={idx} mood={mood} />
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {scene.isPaused && (
                          <Badge variant="failed" icon={Pause}>Paused</Badge>
                        )}
                        {scene.status === 'AWAITING_ACTIONS' && !scene.sceneResolutionText &&
                          (!scene.playerActions || scene.playerActions.length === 0) && (
                          <Button
                            variant="secondary" size="sm"
                            onClick={() => handleRegenerateScene(scene.id)}
                            disabled={regeneratingSceneId === scene.id}
                            title="Regenerate this scene's opening — only available before anyone has acted"
                          >
                            {regeneratingSceneId === scene.id ? 'Regenerating…' : 'Regenerate'}
                          </Button>
                        )}
                        {isAdmin && (
                          <Button
                            variant="ghost" size="sm" className="-ml-3 text-myth-ink-faint sm:ml-0"
                            onClick={() => handleDeleteScene(scene.id)}
                            disabled={deletingSceneId === scene.id}
                            title="Permanently delete this scene"
                          >
                            {deletingSceneId === scene.id ? 'Deleting…' : 'Delete'}
                          </Button>
                        )}
                        {scene.status === 'RESOLVING' && isAdmin && (
                          <Button
                            variant="danger" size="sm"
                            onClick={() => handleResetScene(scene.id)}
                            title="Reset stuck scene"
                          >
                            Reset
                          </Button>
                        )}
                      </div>
                    </div>

                    {scene.stakes && (
                      <p className="mb-4 text-xs font-medium uppercase tracking-wide text-myth-accent">
                        At stake: <span className="normal-case text-myth-ink-muted">{scene.stakes}</span>
                      </p>
                    )}

                    {scene.isPaused && (
                      <div className="bg-myth-danger/10 border border-myth-danger/30 rounded-lg p-4 mb-4 flex items-center justify-between gap-4">
                        <div>
                          <p className="text-myth-danger font-medium">This scene is paused for a safety check-in.</p>
                          <p className="text-myth-danger/70 text-sm mt-1">
                            {scene.pausedReason || 'A player used the X-Card.'} No new actions can be submitted until the campaign host resumes play.
                          </p>
                        </div>
                        {isAdmin && (
                          <Button
                            variant="danger"
                            onClick={() => handleResumeScene(scene.id)}
                          >
                            Resume Scene
                          </Button>
                        )}
                      </div>
                    )}

                    {scene.status === 'RESOLVING' && (
                      <>
                        {showDiceTray && <DiceTray rolls={shownRolls} />}
                        <AILoadingState type="resolution" />
                      </>
                    )}

                    {/* Show intro text only if no resolutions exist yet */}
                    {!scene.sceneResolutionText && (
                      <p className="max-w-prose whitespace-pre-wrap leading-relaxed text-myth-ink-muted">
                        {currentStageText}
                      </p>
                    )}

                    {/* Show resolutions if any exist */}
                    {scene.sceneResolutionText && (
                      <>
                        {showDiceTray && scene.status !== 'RESOLVING' && shownRolls.length > 0 && (
                          <div className="mb-4">
                            <DiceTray rolls={shownRolls} />
                          </div>
                        )}
                        {/* #96: scene illustration, when generation is on for this
                            campaign and the worker has finished. Plain <img>, not
                            next/image — matches this app's only other existing
                            image-rendering convention (wiki/page.tsx), since
                            next/image isn't configured for any remote host yet. */}
                        {sceneImageUrls[scene.id] && (
                          <img
                            src={sceneImageUrls[scene.id]}
                            alt={`Illustration for scene ${scene.sceneNumber}`}
                            className="mt-6 w-full max-h-96 object-cover rounded-lg"
                          />
                        )}
                        {/* Admin-only manual backfill for a scene that never got
                            (or failed to get) its automatic first-exchange image —
                            e.g. one already open when the campaign toggle was
                            turned on. Uses the scene's FIRST exchange for the
                            prompt regardless of how far the scene has moved on
                            since (see generate-image/route.ts). */}
                        {isAdmin && campaign?.sceneImageGenerationEnabled && !sceneImageUrls[scene.id] && (
                          <div className="mt-4 flex items-center gap-3">
                            <Button
                              variant="secondary"
                              onClick={() => handleGenerateSceneImage(scene.id)}
                              disabled={generatingImageFor[scene.id]}
                            >
                              {generatingImageFor[scene.id] ? 'Generating…' : 'Generate scene image'}
                            </Button>
                            {imageGenError[scene.id] && (
                              <span className="text-xs text-myth-danger">{imageGenError[scene.id]}</span>
                            )}
                          </div>
                        )}
                        <div>
                          {/* Opens on what just happened. What came before it in
                              this scene waits behind one line, and each part of
                              it opens and closes on its own. */}
                          {(() => {
                            const resolutions = scene.sceneResolutionText!.split('\n\n---\n\n')
                            const lastIdx = resolutions.length - 1
                            const overrides = expandedExchanges[scene.id]
                            if (resolutions.length === 1) {
                              return (
                                <p className="max-w-prose whitespace-pre-wrap leading-relaxed text-myth-ink-muted">
                                  {resolutions[0]}
                                </p>
                              )
                            }
                            const earlierOpen = showEarlier[scene.id] ?? false
                            return (
                              <>
                              <button
                                type="button"
                                aria-expanded={earlierOpen}
                                onClick={() => setShowEarlier(prev => ({ ...prev, [scene.id]: !earlierOpen }))}
                                className="mb-2 flex min-h-[44px] items-center gap-2 text-sm italic text-myth-ink-faint hover:text-myth-ink-muted touch-manipulation"
                              >
                                {earlierOpen ? <UI_ICONS.expanded className="h-4 w-4" /> : <UI_ICONS.collapsed className="h-4 w-4" />}
                                Earlier in this scene
                              </button>
                              {!earlierOpen ? (
                                <p className="max-w-prose whitespace-pre-wrap leading-relaxed text-myth-ink-muted">
                                  {resolutions[lastIdx]}
                                </p>
                              ) : (
                              <Timeline>
                                {resolutions.map((resolution: string, idx: number) => {
                                  const isExpanded = overrides?.[idx] ?? idx === lastIdx
                                  return (
                                    <TimelineItem
                                      key={idx}
                                      isLast={idx === lastIdx}
                                      tone={idx === lastIdx ? 'accent' : 'muted'}
                                      meta={`Exchange ${idx + 1}`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => setExpandedExchanges(prev => ({
                                          ...prev,
                                          [scene.id]: { ...prev[scene.id], [idx]: !isExpanded },
                                        }))}
                                        // min-h: a collapsed exchange is one
                                        // truncated line, so without this the
                                        // tap target for expanding it is the
                                        // height of that text.
                                        className="group flex min-h-[44px] w-full items-start gap-2 py-1 text-left touch-manipulation"
                                        aria-expanded={isExpanded}
                                      >
                                        {isExpanded ? (
                                          <UI_ICONS.expanded className="mt-1 h-4 w-4 flex-shrink-0 text-myth-ink-faint" />
                                        ) : (
                                          <UI_ICONS.collapsed className="mt-1 h-4 w-4 flex-shrink-0 text-myth-ink-faint" />
                                        )}
                                        {isExpanded ? (
                                          <span className="max-w-prose whitespace-pre-wrap leading-relaxed text-myth-ink-muted">
                                            {resolution}
                                          </span>
                                        ) : (
                                          <span className="max-w-prose truncate text-sm italic text-myth-ink-faint">
                                            {resolution.trim().slice(0, 140)}{resolution.trim().length > 140 ? '…' : ''}
                                          </span>
                                        )}
                                      </button>
                                    </TimelineItem>
                                  )
                                })}
                              </Timeline>
                              )}
                              </>
                            )
                          })()}
                        </div>

                        {/* AI Transparency Panel - Show world state changes */}
                        {sceneWorldStateChanges[scene.id] && sceneWorldStateChanges[scene.id].length > 0 && (
                          <div className="mt-4">
                            <AITransparencyPanel
                              changes={sceneWorldStateChanges[scene.id]}
                              adherence={sceneOutcomeAdherence[scene.id]}
                              moveVariety={sceneMoveVariety[scene.id]}
                              sceneNumber={scene.sceneNumber}
                              isOpen={expandedTransparency[scene.id] !== false}
                              onClose={() => setExpandedTransparency(prev => ({ ...prev, [scene.id]: false }))}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Player Actions - Collapsible */}
                  {scene.playerActions && scene.playerActions.length > 0 && (
                    <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
                      <button
                        onClick={() => setExpandedActions(prev => ({ ...prev, [scene.id]: !prev[scene.id] }))}
                        className="w-full flex items-center justify-between text-left"
                      >
                        <h3 className="font-display text-lg font-semibold text-myth-ink">
                          Player Actions ({scene.playerActions.length})
                        </h3>
                        <span className="text-myth-ink-faint">
                          {(() => { const I = expandedActions[scene.id] ? UI_ICONS.expanded : UI_ICONS.collapsed; return <I className="h-4 w-4" /> })()}
                        </span>
                      </button>
                      {expandedActions[scene.id] && (
                        <div className="space-y-3 mt-4">
                          {scene.playerActions.map((action) => (
                            <div key={action.id} className="bg-myth-surface-sunken rounded-lg p-4">
                              <div className="flex items-start justify-between mb-2">
                                <span className="font-medium text-myth-ink">
                                  {action.character.name}
                                </span>
                                <span className="font-mono text-xs text-myth-ink-faint">
                                  {new Date(action.createdAt).toLocaleTimeString()}
                                </span>
                              </div>
                              <p className="text-myth-ink-muted text-sm">{action.actionText}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Action Form — shown immediately after resolution, same as the
                      first action in a scene. A "save & read later" escape hatch
                      sits alongside it rather than gating it behind an extra click
                      (it used to require clicking "Continue the scene" first,
                      which read as a dead end since neither button looked like
                      "take your turn"). */}
                  {/* #406: one predicate rather than each caller re-deriving the
                      combination of status and isPaused — see lib/game/sceneLifecycle.ts */}
                  {acceptsPlayerActions(scene) && !userHasSubmitted && sitsOut && (
                    <p className="rounded-lg border border-myth-border bg-myth-surface p-5 text-sm text-myth-ink-muted">
                      {selectedCharacter?.name} cannot act right now. The others go on, and the story tells what becomes of them.
                    </p>
                  )}
                  {acceptsPlayerActions(scene) && !userHasSubmitted && !sitsOut && selectedCharacterId && (
                    <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
                      <form onSubmit={(e) => handleSubmitAction(e, scene.id)} className="space-y-4">
                        <div>
                          <div className="mb-2 flex items-baseline justify-between gap-3">
                            <label htmlFor={`action-${scene.id}`} className="font-display text-lg font-semibold text-myth-ink">
                              {isDown ? 'What passes through your mind?' : 'What do you do?'}
                            </label>
                            {(actionText[scene.id] || '').length > ACTION_MAX_LENGTH / 2 && <span
                              className={`font-mono text-xs tabular-nums ${
                                (actionText[scene.id] || '').length > ACTION_MAX_LENGTH - 60
                                  ? 'text-myth-warn'
                                  : 'text-myth-ink-faint'
                              }`}
                            >
                              {(actionText[scene.id] || '').length} / {ACTION_MAX_LENGTH}
                            </span>}
                          </div>
                          <Textarea
                            id={`action-${scene.id}`}
                            wrapperClassName="min-h-[100px]"
                            value={actionText[scene.id] || ''}
                            maxLength={ACTION_MAX_LENGTH}
                            onChange={(e) => setActionText(prev => ({ ...prev, [scene.id]: e.target.value }))}
                            // On a phone the software keyboard covers the
                            // lower half of the viewport, and this field
                            // sits low on the page — without this the box
                            // you're typing into is the part you can't see.
                            onFocus={(e) => {
                              const el = e.currentTarget
                              setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 250)
                            }}
                            placeholder={isDown
                              ? `${selectedCharacter?.name} is down and cannot move. A thought, a dream or a name is enough, and the story goes on from there.`
                              : `Say what ${selectedCharacter?.name || 'your character'} does, in your own words.`}
                            required
                          />
                        </div>

                        {/* Starting points for a blank box. Deterministic
                            templates over text the page already has — see
                            lib/game/actionSuggestions.ts for why this is
                            deliberately not an AI call. Wraps rather than
                            scrolls: a horizontally scrolling row hides
                            options behind an interaction most people never
                            perform. */}
                        {!isDown && <div>
                          <div className="flex flex-wrap gap-2">
                            {buildActionSuggestions({
                              resolutionText: scene.sceneResolutionText,
                              stakes: scene.stakes,
                            }).map((suggestion) => {
                              const Icon = SUGGESTION_ICONS[suggestion.kind]
                              return (
                                <button
                                  key={suggestion.kind}
                                  type="button"
                                  onClick={() => setActionText(prev => ({ ...prev, [scene.id]: suggestion.text }))}
                                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-myth-border px-3 text-xs text-myth-ink-muted transition-colors hover:border-myth-border-strong hover:text-myth-ink touch-manipulation"
                                >
                                  <Icon className="h-3.5 w-3.5 flex-shrink-0" />
                                  {suggestion.label}
                                </button>
                              )
                            })}
                          </div>
                        </div>}

                        <Button
                          variant="primary"
                          fullWidth
                          type="submit"
                          loading={submitting[scene.id]}
                          iconRight={ChevronRight}
                        >
                          {submitting[scene.id] ? 'Sending…' : isDown ? 'Go on' : 'Do it'}
                        </Button>
                      </form>
                    </div>
                  )}

                  {/* User already submitted */}
                  {scene.status === 'AWAITING_ACTIONS' && userHasSubmitted && (
                    <div className="rounded-lg border border-myth-good/30 bg-myth-good/10 p-5">
                      <p className="text-myth-good text-sm">
                        You&rsquo;ve submitted your action. Waiting for other participants…
                      </p>
                    </div>
                  )}

                  {/* Ask the GM — an out-of-character clarifying question,
                      not a turn. Available independent of whether the real
                      action has been submitted yet: asking a question
                      shouldn't be blocked by having already committed your
                      action for this exchange. */}
                  {scene.status === 'AWAITING_ACTIONS' && selectedCharacterId && (
                    <div className="rounded-lg border border-myth-border/40 bg-myth-surface/30 p-5">
                      <button
                        type="button"
                        onClick={() => setShowAskGm(prev => ({ ...prev, [scene.id]: !prev[scene.id] }))}
                        className={`flex items-center justify-between w-full text-left ${TOUCH_HEIGHT}`}
                      >
                        <div>
                          <h3 className="flex items-center gap-1.5 text-sm font-medium text-myth-ink-muted"><MessageSquare className="h-4 w-4" />Ask MythOS a question</h3>
                          <p className="text-xs text-myth-ink-faint mt-0.5">
                            It does not use your turn.
                          </p>
                        </div>
                        {(() => { const I = showAskGm[scene.id] ? UI_ICONS.expanded : UI_ICONS.collapsed; return <I className="ml-3 h-4 w-4 flex-shrink-0 text-myth-ink-faint" /> })()}
                      </button>

                      {showAskGm[scene.id] && (
                        <div className="mt-4 space-y-3">
                          {scene.gmClarifications && scene.gmClarifications.length > 0 && (
                            <div className="space-y-2">
                              {scene.gmClarifications.map((c) => (
                                <div key={c.id} className="bg-myth-surface-sunken rounded-lg p-3 text-sm">
                                  <p className="text-myth-ink-muted">
                                    <span className="text-xs uppercase tracking-wide text-myth-ink-faint mr-1.5">[OOC]</span>
                                    <span className="font-medium">{c.character?.name}</span>
                                    {' asks: '}
                                    <span className="text-myth-ink-muted">{c.question}</span>
                                  </p>
                                  <p className="text-myth-ink mt-1.5 pl-3 border-l-2 border-myth-border">{c.answer}</p>
                                </div>
                              ))}
                            </div>
                          )}

                          {askGmError[scene.id] && (
                            <p className="text-xs text-myth-danger">{askGmError[scene.id]}</p>
                          )}

                          <form onSubmit={(e) => handleAskGm(e, scene.id)} className="flex gap-2">
                            <Input
                              wrapperClassName="flex-1"
                              type="text"
                              value={askGmText[scene.id] || ''}
                              onChange={(e) => setAskGmText(prev => ({ ...prev, [scene.id]: e.target.value }))}
                              placeholder="e.g. What can I see on this person?"
                              maxLength={500}
                            />
                            <Button
                              variant="secondary"
                              type="submit"
                              disabled={askingGm[scene.id] || !askGmText[scene.id]?.trim()}
                            >
                              {askingGm[scene.id] ? 'Asking...' : 'Ask'}
                            </Button>
                          </form>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Scene controls — visible to every player: there is no
                      human GM, the AI narrates and the table drives pacing.
                      Only force-resolve (a rescue tool for a lost
                      auto-resolve) stays host-only. */}
                  {acceptsPlayerActions(scene) && (() => {
                    const waiting = stillToAct(scene, party, activeScenes)
                    const allParticipantsSubmitted = waiting.length === 0 && (scene.playerActions || []).length > 0

                    return (
                      <div className={`rounded-lg border p-5 ${allParticipantsSubmitted ? 'bg-myth-good/10 border-myth-good/30' : 'bg-myth-info/10 border-myth-info/30'}`}>
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                          <div className="flex-1">
                            {allParticipantsSubmitted ? (
                              <p className="text-myth-good text-sm">
                                Everyone has acted. The story moves on by itself.
                              </p>
                            ) : waiting.length === 0 ? (
                              <p className="text-myth-ink-muted text-sm">
                                Nobody here is able to act. End the scene to go on.
                              </p>
                            ) : (
                              <p className="text-myth-ink-muted text-sm">
                                <Hourglass className="mr-1 inline h-3 w-3 align-[-0.1em]" />Waiting on {inWords(waiting.map((c) => c.name))}. The story moves on once everyone has acted.
                              </p>
                            )}
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                            {/* Host-only rescue: before everyone submits it's
                                a force, and after everyone submits it's the
                                recovery path for a lost auto-resolve — hiding
                                it in that state left stuck scenes with no way
                                out. */}
                            {isAdmin && (
                              <Button
                                variant={allParticipantsSubmitted ? 'primary' : 'secondary'}
                                onClick={() => handleResolveScene(scene.id)}
                                disabled={resolving}
                                title={
                                  allParticipantsSubmitted
                                    ? 'Kick off resolution if auto-resolve did not start'
                                    : 'Force resolution before everyone submits'
                                }
                              >
                                {resolving
                                  ? 'Resolving...'
                                  : allParticipantsSubmitted
                                    ? 'Resolve Now'
                                    : 'Go on without them'}
                              </Button>
                            )}
                            <Button
                              variant={waiting.length === 0 ? 'secondary' : 'ghost'}
                              onClick={() => handleEndScene(scene.id)}
                              disabled={endingScene}
                              title="Ends this scene for everyone. The player who ends a scene pays its cost."
                            >
                              {endingScene ? 'Ending...' : 'End Scene'}
                            </Button>
                          </div>
                        </div>
                      </div>
                    )
                  })()}
                </div>
              )
            })
          ) : userCharacters.length === 0 && activeScenes.length > 0 ? null : (
            <div className="rounded-lg border border-myth-border bg-myth-surface px-5 py-8 sm:py-12">
              <div className="text-center mb-8">
                <Scroll className="mx-auto mb-4 h-12 w-12 text-myth-ink-faint" />
                <h2 className="font-display text-xl font-semibold text-myth-ink mb-2">
                  {resolvedScenes.length > 0 ? 'That scene is over.' : activeScenes.length > 0 ? 'The others are in a scene already.' : 'Nothing has happened yet.'}
                </h2>
                <p className="text-myth-ink-muted mb-6">
                  {resolvedScenes.length > 0 ? (
                    <>The story goes on from where you left it.</>
                  ) : (
                    <>{activeScenes.length > 0 ? 'Open one of your own, and MythOS will set it for you.' : 'Open the first scene, and MythOS will set it for you.'}</>
                  )}
                </p>
              </div>

              {/* Show story context if there are resolved scenes */}
              {resolvedScenes.length > 0 && (
                <div className="max-w-2xl mx-auto mb-8">
                  <div className="bg-myth-surface-sunken rounded-lg p-4 border border-myth-border">
                    <div className="flex items-start gap-3 mb-3">
                      <BookOpen className="h-5 w-5 flex-shrink-0" />
                      <div className="flex-1">
                        <h3 className="font-display text-myth-ink mb-1">Last Scene Summary</h3>
                        <p className="text-sm text-myth-ink-muted line-clamp-3">
                          {resolvedScenes[0].sceneResolutionText
                            ? truncateWithEllipsis(resolvedScenes[0].sceneResolutionText, 200)
                            : 'Scene resolved'}
                        </p>
                      </div>
                    </div>
                    <Link
                      href={`/campaigns/${campaignId}/story-log`}
                      className="text-xs text-myth-ink-muted hover:text-myth-ink transition-colors"
                    >
                      View complete story log
                    </Link>
                  </div>
                </div>
              )}

              {/* Action buttons — every player can start the next scene:
                  the AI is the GM, the table drives pacing. */}
              {(
                <div className="max-w-2xl mx-auto space-y-4">
                  {!showSceneOptions ? (
                    <>
                      <Button
                        variant={userCharacters.length === 0 ? 'ghost' : 'primary'} size="lg" fullWidth
                        onClick={handleContinueStory}
                        disabled={startingScene}
                      >
                        {startingScene ? (
                          <span className="flex items-center justify-center gap-2">
                            <Spinner className="h-5 w-5" />
                            Opening the scene…
                          </span>
                        ) : (
                          <span className="flex items-center justify-center gap-2">
                            {resolvedScenes.length > 0 ? 'Continue the story' : 'Begin the story'}
                          </span>
                        )}
                      </Button>

                      {resolvedScenes.length > 0 && free.length > 1 && (
                        <Button
                          variant="ghost" size="sm" className="w-full"
                          onClick={() => setShowSceneOptions(true)}
                        >
                          Choose who the next scene follows
                        </Button>
                      )}

                    </>
                  ) : (
                    <div className="bg-myth-surface-sunken rounded-lg border border-myth-border p-6">
                      <div className="flex items-center justify-between mb-4">
                        <h3 className="font-display text-myth-ink text-lg">Who does the next scene follow?</h3>
                        <IconButton
                          icon={X}
                          label="Close"
                          size="sm"
                          onClick={() => {
                            setShowSceneOptions(false)
                            setSelectedSceneCharacters([])
                          }}
                        />
                      </div>

                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-2 max-h-60 overflow-y-auto">
                          {free.map((character) => (
                            <label
                              key={character.id}
                              className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all ${
                                selectedSceneCharacters.includes(character.id)
                                  ? 'bg-myth-accent/10 border-myth-accent/40'
                                  : 'bg-myth-surface-sunken border-myth-border hover:border-myth-border-strong'
                              }`}
                            >
                              <Checkbox
                                wrapperClassName="w-4 h-4" className="accent-myth-accent"
                                checked={selectedSceneCharacters.includes(character.id)}
                                onChange={() => toggleCharacterSelection(character.id)}
                              />
                              <div className="flex-1">
                                <div className="font-medium text-myth-ink">{character.name}</div>
                                <div className="text-xs text-myth-ink-muted truncate">
                                  {character.description}
                                </div>
                              </div>
                            </label>
                          ))}
                        </div>

                        <Button
                          variant="secondary" fullWidth
                          onClick={handleCharacterFocusedScene}
                          disabled={startingScene || selectedSceneCharacters.length === 0}
                        >
                          {startingScene ? 'Opening the scene…' : 'Begin the scene'}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Beside the scene on a wide screen. On a phone it is folded under
            it, apart from what somebody needs in order to act. */}
        <div className="space-y-4 lg:space-y-6">
          {userCharacters.length > 1 && characterPanel}
          {sceneTurnInfo && turnOrderPanel}
          <PhoneFold title="Around this scene">
            <div className="space-y-4 lg:space-y-6">
              {userCharacters.length === 1 && characterPanel}
              {!sceneTurnInfo && turnOrderPanel}
              <MapViewerPanel
                activeMap={activeMap}
                characterName={selectedCharacter?.name || ''}
              />

              <WorldMapPanel campaignId={campaignId} />

              <SceneChatPanel
                currentScene={currentScene}
                user={user}
                campaignId={campaignId}
                userCharacters={userCharacters}
              />

              <ActiveClocksPanel clocks={campaign?.clocks} campaignId={campaignId} />

              {/* #523: the world does not stop while a scene runs, and until
                  now nothing said so mid-session. Windowed on the scene, so
                  it resets when a new one starts. */}
              <WorldPulsePanel campaignId={campaignId} sceneId={currentScene?.id} />

              <RecentTimelinePanel timeline={campaign?.timeline} campaignId={campaignId} />
            </div>
          </PhoneFold>
          <div className="sm:hidden">
            <ReportContentModal campaignId={campaignId} />
          </div>
        </div>
      </div>
      </main>

      <TavernNav campaignId={campaignId} />

      {/* Character Snapshot Modal */}
      {selectedCharacterId && (
        <CharacterSnapshotModal
          characterId={selectedCharacterId}
          campaignId={campaignId}
          isOpen={showCharacterSnapshot}
          onClose={() => setShowCharacterSnapshot(false)}
        />
      )}

      {/* Keyboard Shortcuts Modal */}
      <KeyboardShortcutsModal
        isOpen={showKeyboardShortcuts}
        onClose={() => setShowKeyboardShortcuts(false)}
      />

      {/* Insufficient Funds Modal */}
      {showInsufficientFunds && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/70 z-50"
            onClick={() => setShowInsufficientFunds(false)}
          />

          {/* Modal */}
          <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[calc(100%-2rem)] max-w-lg">
            <div className="bg-myth-surface-raised border border-myth-danger/30 rounded-lg shadow-2xl shadow-black/50 p-6 animate-scale-in">
              <div className="flex items-start gap-4 mb-4">
                <div className="flex-shrink-0 w-12 h-12 rounded-full bg-myth-danger/10 flex items-center justify-center">
                  <svg
                    className="w-6 h-6 text-myth-danger"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                </div>
                <div className="flex-1">
                  <h3 className="font-display text-xl font-semibold text-myth-ink mb-2">Insufficient Funds</h3>
                  <p className="text-myth-ink-muted text-sm leading-relaxed">
                    {insufficientFundsDetails}
                  </p>
                </div>
              </div>

              <div className="bg-myth-surface-sunken border border-myth-border rounded-lg p-4 mb-6">
                <p className="text-xs font-semibold text-myth-ink-muted mb-2">Pricing:</p>
                <div className="text-xs text-myth-ink-muted space-y-1">
                  <p>You pay after each turn, based on how much work the turn took, split evenly across everyone in the scene. A turn is usually around 15 to 25 cents in total.</p>
                </div>
              </div>

              <TopUpPicker campaignId={campaignId} onCancel={() => setShowInsufficientFunds(false)} />
            </div>
          </div>
        </>
      )}
    </TavernPage>
  )
}
