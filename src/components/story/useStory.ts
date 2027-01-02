'use client'

// What the story page knows: the campaign, its scenes, and whose eyes it is
// seen through. Kept current by useStoryLive.ts.

import type { StoryCharacter, StoryScene } from '@/lib/game/activeScene'
import type { StoryClock } from '@/components/scene/ActiveClocksPanel'
import type { StoryEvent } from '@/components/scene/RecentTimelinePanel'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { authenticatedFetch, isAuthenticated, getUser, setLastCampaignId } from '@/lib/clientAuth'
import type { MapData } from '@/lib/maps/map-service'
import type { WorldStateChange } from '@/components/scene/AITransparencyPanel'
import { extractWorldStateChanges, extractOutcomeAdherence, extractMoveVariety } from '@/lib/game/worldStateChanges'
import type { AdherenceResult } from '@/lib/game/outcomeAdherence'
import type { MoveVarietyResult } from '@/lib/game/moveVariety'
import type { ShownRoll } from '@/lib/game/rollShow'
import { canParticipateInScene, freeCharacters, groupsByPlace, type PartyMember } from '@/lib/game/party'

// Typed so a field read off the wrong level fails to compile; this was `any`
// holding the whole response, and half the page quietly read undefined.
/** Only what the page shows of a scene that is over. */
type ResolvedScene = Pick<StoryScene, 'id' | 'status' | 'sceneResolutionText'>

interface StoryCampaign {
  title: string
  characters?: PartyMember[]
  locations?: { id: string; name: string }[]
  clocks?: StoryClock[]
  timeline?: StoryEvent[]
  worldMeta?: { currentInGameDate?: string | null } | null
  sceneImageGenerationEnabled?: boolean
}

const SAVED_TURN_CHECK_MS = 60_000

export function useStory() {
  const router = useRouter()

  const params = useParams()

  const campaignId = params.id as string

  const [campaign, setCampaign] = useState<StoryCampaign | null>(null)
  const [userRole, setUserRole] = useState<string | null>(null)
  const [activeScenes, setActiveScenes] = useState<StoryScene[]>([])
  const [resolvedScenes, setResolvedScenes] = useState<ResolvedScene[]>([])
  const [userCharacters, setUserCharacters] = useState<StoryCharacter[]>([])
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [activeMap, setActiveMap] = useState<MapData | null>(null)
  const [sceneWorldStateChanges, setSceneWorldStateChanges] = useState<Record<string, WorldStateChange[]>>({})
  // #96: scene illustration. Populated two ways: on load, from each
  // scene's sceneImage field (attached by GET /scene, since SceneImage
  // has no Prisma relation to ride an `include` on); live, from the
  // scene:image-ready Pusher event below for a generation kicked off
  // while the page is open.
  const [sceneImageUrls, setSceneImageUrls] = useState<Record<string, string>>({})
  // Admin-only manual backfill (generate-image route) for a scene that
  // never got — or failed to get — its automatic first-exchange image,
  // e.g. one already open when sceneImageGenerationEnabled was turned on.
  const [generatingImageFor, setGeneratingImageFor] = useState<Record<string, boolean>>({})
  const [imageGenError, setImageGenError] = useState<Record<string, string>>({})
  const [sceneOutcomeAdherence, setSceneOutcomeAdherence] = useState<Record<string, AdherenceResult>>({})
  const [sceneMoveVariety, setSceneMoveVariety] = useState<Record<string, MoveVarietyResult>>({})
  // Which of several genuinely concurrent scenes (a split party) the
  // viewer is currently looking at. Falls back to the first available
  // scene below rather than needing to be kept in sync on every
  // load/resolve/end — a stale id from a scene that just resolved or
  // ended simply stops matching and the fallback takes over.
  const [activeSceneId, setActiveSceneId] = useState<string | null>(null)
  // Turn order — an opt-in, advisory queue layered on top of the scene's
  // real (simultaneous) action collection; see TurnTracker's doc comment.
  // null = no turn tracker exists for this scene (the default/only state
  // until a player enables one).
  const [sceneTurnInfo, setSceneTurnInfo] = useState<object | null>(null)
  const [resolvingMessage, setResolvingMessage] = useState('')
  const [turnSaved, setTurnSaved] = useState(false)
  const [shownRolls, setShownRolls] = useState<ShownRoll[]>([])
  const [showDiceTray, setShowDiceTray] = useState(false)

  const user = getUser()

  const isAdmin = userRole === 'ADMIN'

  // The scene(s) the viewer's selected character can actually act in.
  // Picking activeScenes[0] unconditionally (the old behavior) broke down
  // the moment more than one scene could be active at once (a split
  // party): a player would see chat/turn-order/map for whichever scene
  // happened to be created first, not the one their own character is in.
  const availableScenes = useMemo(
    () => activeScenes.filter(scene => selectedCharacterId && canParticipateInScene(scene, selectedCharacterId, activeScenes)),
    [activeScenes, selectedCharacterId]
  )

  // The scene the viewer is actively looking at — the tab they picked,
  // when they've genuinely got more than one concurrent scene available,
  // otherwise just the one they've got.
  const currentScene = availableScenes.find(s => s.id === activeSceneId) ?? availableScenes[0] ?? null

  // Two or more groups means the party is apart. Nothing splits it on its
  // own: the table chooses to.
  const party = useMemo(() => campaign?.characters ?? [], [campaign])

  const free = useMemo(() => freeCharacters(party, activeScenes), [party, activeScenes])

  const placeGroups = useMemo(() => groupsByPlace(free), [free])

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    loadData()
    authenticatedFetch('/api/user')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setShowDiceTray(!!data?.user?.showDiceTray))
      .catch(() => {})
  }, [campaignId])

  // Live messages are handled by what was there when the page opened, before
  // the setting was read, so it is looked up each time.
  const wantsDice = useRef(false)
  wantsDice.current = showDiceTray
  const loadRolls = async (sceneId: string) => {
    if (!wantsDice.current) { setShownRolls([]); return }
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/scenes/${sceneId}/rolls`)
      if (!response.ok) return
      const data = await response.json()
      setShownRolls(Array.isArray(data.rolls) ? data.rolls : [])
    } catch {
      // The narration still arrives without the tray.
    }
  }

  const loadData = async () => {
    try {
      // Load campaign data
      const campResponse = await authenticatedFetch(`/api/campaigns/${campaignId}`)
      if (!campResponse.ok) throw new Error('Failed to load campaign')
      const campData = await campResponse.json()
      if (campData.campaign?.characters) {
        // Nobody plays them any more, so no scene or turn order can need them.
        campData.campaign.characters = campData.campaign.characters.filter((c: StoryCharacter) => !c.away)
      }
      setCampaign(campData.campaign)
      setUserRole(campData.userRole)
      setLastCampaignId(campaignId)

      // Load active scenes
      const sceneResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/scene`)
      if (!sceneResponse.ok) throw new Error('Failed to load scenes')
      const sceneData = await sceneResponse.json()
      setActiveScenes(sceneData.scenes || [])
      setTurnSaved(Boolean(sceneData.turnSaved))
      const loadedImages: Record<string, string> = {}
      for (const s of sceneData.scenes || []) {
        if (s.sceneImage?.status === 'COMPLETED' && s.sceneImage?.imageUrl) {
          loadedImages[s.id] = s.sceneImage.imageUrl
        }
      }
      if (Object.keys(loadedImages).length > 0) {
        setSceneImageUrls(prev => ({ ...loadedImages, ...prev }))
      }

      // Load all scenes to find resolved ones
      try {
        const allScenesResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/scenes`)
        if (allScenesResponse.ok) {
          const allScenesData = await allScenesResponse.json()
          const resolved = allScenesData.scenes?.filter((s: ResolvedScene) => s.status === 'RESOLVED') || []
          setResolvedScenes(resolved)
        }
      } catch (err) {
        console.error('Failed to load resolved scenes:', err)
        // Not critical - continue without resolved scenes
      }

      // Load world state changes for scenes
      const changesMap: Record<string, WorldStateChange[]> = {}
      const adherenceMap: Record<string, AdherenceResult> = {}
      const moveVarietyMap: Record<string, MoveVarietyResult> = {}
      for (const scene of sceneData.scenes || []) {
        // Shape lives in one place (world-state-tracker) rather than being
        // hand-read out of an untyped Json blob here.
        const sceneChanges = extractWorldStateChanges(scene.consequences)
        if (sceneChanges.length > 0) {
          changesMap[scene.id] = sceneChanges
        }
        const adherence = extractOutcomeAdherence(scene.consequences)
        if (adherence) {
          adherenceMap[scene.id] = adherence
        }
        const moveVariety = extractMoveVariety(scene.consequences)
        if (moveVariety) {
          moveVarietyMap[scene.id] = moveVariety
        }
      }
      setSceneWorldStateChanges(changesMap)
      setSceneOutcomeAdherence(adherenceMap)
      setSceneMoveVariety(moveVarietyMap)

      // Get user's characters
      const userChars = campData.campaign?.characters?.filter(
        (c: StoryCharacter) => c.userId === user?.id
      ) || []
      setUserCharacters(userChars)
      if (userChars.length > 0 && !selectedCharacterId) {
        setSelectedCharacterId(userChars[0].id)
      }

      // Load active map
      try {
        const mapResponse = await authenticatedFetch(`/api/campaigns/${campaignId}/maps/active`)
        if (mapResponse.ok) {
          const mapData = await mapResponse.json()
          setActiveMap(mapData.map)
        }
      } catch (mapErr) {
        // Map loading is optional, don't fail the whole page
        console.error('Failed to load map:', mapErr)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data')
    } finally {
      setLoading(false)
    }
  }

  // Asking is also what sends a saved turn on its way.
  useEffect(() => {
    if (!turnSaved) return
    const again = setInterval(loadData, SAVED_TURN_CHECK_MS)
    return () => clearInterval(again)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only while one is waiting
  }, [turnSaved])

  const loadTurnInfo = async (sceneId: string) => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/turns?sceneId=${sceneId}`)
      if (response.ok) {
        const json = await response.json()
        setSceneTurnInfo(json.turnInfo)
      }
    } catch {
      // Non-critical — the "Enable turn order" prompt just won't reflect
      // an already-active tracker until the next Pusher update or reload.
    }
  }

  useEffect(() => {
    if (currentScene?.id) {
      loadTurnInfo(currentScene.id)
      loadRolls(currentScene.id)
    } else {
      setSceneTurnInfo(null)
      setShownRolls([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentScene?.id, currentScene?.status, showDiceTray])

  return {
    router, campaignId, campaign, activeScenes, resolvedScenes, userCharacters, selectedCharacterId,
    setSelectedCharacterId, loading, error, setError, success, setSuccess, activeMap, setActiveMap,
    sceneWorldStateChanges, sceneImageUrls, setSceneImageUrls, generatingImageFor, setGeneratingImageFor,
    imageGenError, setImageGenError, sceneOutcomeAdherence, sceneMoveVariety, setActiveSceneId, sceneTurnInfo,
    setSceneTurnInfo, resolvingMessage, setResolvingMessage, turnSaved, setTurnSaved, user, isAdmin,
    availableScenes, currentScene, party, free, placeGroups, loadData, loadTurnInfo,
    shownRolls, setShownRolls, loadRolls, showDiceTray,
  }
}

export type Story = ReturnType<typeof useStory>
