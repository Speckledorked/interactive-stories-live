'use client'

// Everything somebody can do from the story page, and what they are in the
// middle of typing.

import { useEffect, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { useCommandPalette } from '@/contexts/CommandPaletteContext'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import type { Story } from './useStory'

export function useStoryActions(story: Story) {
  const {
    router, campaignId, campaign, activeScenes, selectedCharacterId, setError, setSuccess,
    setGeneratingImageFor, setImageGenError, setSceneTurnInfo, isAdmin, currentScene, placeGroups, loadData,
    loadTurnInfo,
  } = story

  const [actionText, setActionText] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({})
  // Ask-the-GM: an out-of-character clarifying question, deliberately
  // separate from the action form's state — asking a question shouldn't be
  // blocked by having already submitted your real action for this exchange.
  const [askGmText, setAskGmText] = useState<Record<string, string>>({})
  const [askingGm, setAskingGm] = useState<Record<string, boolean>>({})
  const [askGmError, setAskGmError] = useState<Record<string, string>>({})
  const [resolving, setResolving] = useState(false)
  const [startingScene, setStartingScene] = useState(false)
  const [endingScene, setEndingScene] = useState(false)
  const [regeneratingSceneId, setRegeneratingSceneId] = useState<string | null>(null)
  const [deletingSceneId, setDeletingSceneId] = useState<string | null>(null)
  const [showKeyboardShortcuts, setShowKeyboardShortcuts] = useState(false)
  const [enablingTurnOrder, setEnablingTurnOrder] = useState(false)
  const [endingTurnOrder, setEndingTurnOrder] = useState(false)
  const [showSceneOptions, setShowSceneOptions] = useState(false)
  const [selectedSceneCharacters, setSelectedSceneCharacters] = useState<string[]>([])
  const [showInsufficientFunds, setShowInsufficientFunds] = useState(false)
  const [insufficientFundsDetails, setInsufficientFundsDetails] = useState('')

  // Command palette context
  const { setContext, registerAction } = useCommandPalette()

  const handleEnableTurnOrder = async () => {
    if (!currentScene?.id) return
    setEnablingTurnOrder(true)
    try {
      const participants = (campaign?.characters || [])
        .filter((c) => c.isAlive !== false)
        .map((c) => ({ userId: c.userId, characterId: c.id, name: c.name }))

      if (participants.length === 0) {
        setError('No characters to put in turn order yet.')
        return
      }

      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/turns`, {
        method: 'POST',
        body: JSON.stringify({ action: 'initialize', sceneId: currentScene.id, participants }),
      })

      if (response.ok) {
        await loadTurnInfo(currentScene.id)
      } else {
        const data = await response.json()
        setError(data.error || 'Failed to enable turn order')
      }
    } catch {
      setError('Failed to enable turn order')
    } finally {
      setEnablingTurnOrder(false)
    }
  }

  const handleEndTurnOrder = async () => {
    if (!currentScene?.id) return
    setEndingTurnOrder(true)
    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/turns?sceneId=${currentScene.id}`,
        { method: 'DELETE' }
      )
      if (response.ok) {
        setSceneTurnInfo(null)
      }
    } finally {
      setEndingTurnOrder(false)
    }
  }

  // Set command palette context
  useEffect(() => {
    setContext({ campaignId, sceneId: currentScene?.id })
  }, [campaignId, currentScene?.id, setContext])

  // Register command palette actions
  useEffect(() => {
    registerAction('submit-action', () => {
      const firstScene = activeScenes[0]
      if (firstScene) {
        const formEvent = { preventDefault: () => {} } as React.FormEvent
        handleSubmitAction(formEvent, firstScene.id)
      }
    })

    registerAction('resolve-exchange', () => {
      if (currentScene) handleResolveScene(currentScene.id)
    })

    registerAction('end-scene', () => {
      if (currentScene) handleEndScene(currentScene.id)
    })

    registerAction('create-character', () => {
      router.push(`/campaigns/${campaignId}`)
    })

    registerAction('show-shortcuts', () => {
      setShowKeyboardShortcuts(true)
    })
  }, [activeScenes, currentScene, registerAction, campaignId, router])

  // Keyboard shortcuts
  useKeyboardShortcuts({
    campaignId,
    onSubmitAction: () => {
      const firstScene = activeScenes[0]
      if (firstScene && selectedCharacterId && actionText[firstScene.id]?.trim()) {
        const formEvent = { preventDefault: () => {} } as React.FormEvent
        handleSubmitAction(formEvent, firstScene.id)
      }
    },
    onResolveExchange: () => {
      // Force-resolve is a host-only rescue tool; normal resolution
      // fires automatically once everyone has acted.
      if (currentScene && isAdmin) handleResolveScene(currentScene.id)
    },
    onEndScene: () => {
      // Any player — story pacing belongs to the table, not a human GM.
      if (currentScene) handleEndScene(currentScene.id)
    },
    onStartScene: () => {
      handleStartNewScene()
    },
    onShowShortcuts: () => {
      setShowKeyboardShortcuts(true)
    }
  })

  const handleSubmitAction = async (e: React.FormEvent, sceneId: string) => {
    e.preventDefault()
    if (!sceneId || !selectedCharacterId || !actionText[sceneId]?.trim()) return

    setSubmitting(prev => ({ ...prev, [sceneId]: true }))
    setError('')
    setSuccess('')

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/scene`, {
        method: 'POST',
        body: JSON.stringify({
          sceneId,
          characterId: selectedCharacterId,
          actionText: actionText[sceneId].trim()
        })
      })

      if (!response.ok) {
        const data = await response.json()
        if (response.status === 402) {
          setInsufficientFundsDetails(data.details || 'You need to add funds to take this turn.')
          setShowInsufficientFunds(true)
          return
        }
        throw new Error(data.error || 'Failed to submit action')
      }

      setSuccess('Action submitted! The scene will auto-resolve once everyone has acted.')
      setActionText(prev => ({ ...prev, [sceneId]: '' }))
      await loadData() // Reload to show new action
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit action')
    } finally {
      setSubmitting(prev => ({ ...prev, [sceneId]: false }))
    }
  }

  // Ask-the-GM: an out-of-character clarifying question. Deliberately a
  // separate endpoint from handleSubmitAction — this never creates a
  // PlayerAction, never rolls dice, never counts toward the exchange.
  const handleAskGm = async (e: React.FormEvent, sceneId: string) => {
    e.preventDefault()
    const question = askGmText[sceneId]?.trim()
    if (!question || !selectedCharacterId) return

    setAskingGm(prev => ({ ...prev, [sceneId]: true }))
    setAskGmError(prev => ({ ...prev, [sceneId]: '' }))

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/scene/ask-gm`, {
        method: 'POST',
        body: JSON.stringify({ sceneId, characterId: selectedCharacterId, question })
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to ask the GM')
      }

      setAskGmText(prev => ({ ...prev, [sceneId]: '' }))
      await loadData() // Reload to show the new clarification
    } catch (err) {
      setAskGmError(prev => ({ ...prev, [sceneId]: err instanceof Error ? err.message : 'Failed to ask the GM' }))
    } finally {
      setAskingGm(prev => ({ ...prev, [sceneId]: false }))
    }
  }

  const handleResolveScene = async (sceneId?: string) => {
    const targetSceneId = sceneId || currentScene?.id
    if (!targetSceneId) return

    setResolving(true)
    setError('')
    setSuccess('')

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/resolve-scene`,
        {
          method: 'POST',
          body: JSON.stringify({ sceneId: targetSceneId })
        }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to resolve scene')
      }

      setSuccess('Resolution started — MythOS is writing. Results will appear here shortly.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve scene')
    } finally {
      setResolving(false)
    }
  }

  const handleStartNewScene = async (characterIds?: string[]) => {
    setError('')
    setSuccess('')
    setStartingScene(true)

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/start-scene`,
        {
          method: 'POST',
          body: JSON.stringify({ characterIds })
        }
      )

      if (!response.ok) {
        const data = await response.json()
        if (response.status === 402) {
          setInsufficientFundsDetails(data.details || 'You need to add funds to start a scene.')
          setShowInsufficientFunds(true)
          return
        }
        throw new Error(data.error || 'Failed to start scene')
      }

      setSuccess('New scene started!')
      setShowSceneOptions(false)
      setSelectedSceneCharacters([])
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start scene')
    } finally {
      setStartingScene(false)
    }
  }

  // One scene per place. The groups never overlap, so these cannot conflict
  // with each other or with start-scene's own check.
  const handleStartSplitPartyScenes = async () => {
    setError('')
    setSuccess('')
    setStartingScene(true)
    try {
      for (const { characters } of placeGroups) {
        const response = await authenticatedFetch(
          `/api/campaigns/${campaignId}/start-scene`,
          {
            method: 'POST',
            body: JSON.stringify({ characterIds: characters.map((c) => c.id) })
          }
        )
        if (!response.ok) {
          const data = await response.json()
          if (response.status === 402) {
            setInsufficientFundsDetails(data.details || 'You need to add funds to start a scene.')
            setShowInsufficientFunds(true)
            return
          }
          throw new Error(data.error || 'Failed to start a scene')
        }
      }
      setSuccess('Each place now has its own scene.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start the scenes')
    } finally {
      // Even when one fails: the ones before it have started.
      await loadData()
      setStartingScene(false)
    }
  }

  const handleContinueStory = () => {
    handleStartNewScene() // No character IDs - AI chooses based on story flow
  }

  const handleCharacterFocusedScene = () => {
    if (selectedSceneCharacters.length === 0) {
      setError('Please select at least one character')
      return
    }
    handleStartNewScene(selectedSceneCharacters)
  }

  const toggleCharacterSelection = (characterId: string) => {
    setSelectedSceneCharacters(prev =>
      prev.includes(characterId)
        ? prev.filter(id => id !== characterId)
        : [...prev, characterId]
    )
  }

  const handleEndScene = async (sceneId: string) => {
    setError('')
    setSuccess('')
    setEndingScene(true)

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/end-scene`,
        {
          method: 'POST',
          body: JSON.stringify({ sceneId })
        }
      )

      if (!response.ok) {
        const data = await response.json()
        if (response.status === 402) {
          setInsufficientFundsDetails(data.details || 'You need to add funds to end this scene.')
          setShowInsufficientFunds(true)
          return
        }
        throw new Error(data.error || 'Failed to end scene')
      }

      const { ended } = await response.json()
      setSuccess(ended ? 'Scene ended!' : 'MythOS is writing how the scene ends. It closes once that is told.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to end scene')
    } finally {
      setEndingScene(false)
    }
  }

  // Admin-only manual backfill for a scene that never got — or failed to
  // get — its automatic first-exchange image (e.g. one already open when
  // sceneImageGenerationEnabled was turned on). Relies on the existing
  // scene:image-ready Pusher listener to pick up a success; on a server-
  // side failure there is no equivalent push event, so a bounded timeout
  // clears the "Generating…" state instead of hanging forever — the same
  // stuck-button bug already found and fixed once this session for the
  // campaign hero image, not worth reintroducing here.
  const handleGenerateSceneImage = async (sceneId: string) => {
    setImageGenError(prev => ({ ...prev, [sceneId]: '' }))
    setGeneratingImageFor(prev => ({ ...prev, [sceneId]: true }))
    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/scenes/${sceneId}/generate-image`,
        { method: 'POST' }
      )
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to start scene image generation')
      }
      setTimeout(() => {
        setGeneratingImageFor(prev => {
          if (!prev[sceneId]) return prev
          setImageGenError(errPrev => ({ ...errPrev, [sceneId]: 'Still processing — refresh in a bit to check.' }))
          return { ...prev, [sceneId]: false }
        })
      }, 60000)
    } catch (err) {
      setImageGenError(prev => ({ ...prev, [sceneId]: err instanceof Error ? err.message : 'Failed to start scene image generation' }))
      setGeneratingImageFor(prev => ({ ...prev, [sceneId]: false }))
    }
  }

  const handleResetScene = async (sceneId: string) => {
    if (!confirm('Are you sure you want to reset this stuck scene? This will set it back to AWAITING_ACTIONS state.')) {
      return
    }

    setError('')
    setSuccess('')

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/scenes/${sceneId}/reset`,
        {
          method: 'POST'
        }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to reset scene')
      }

      setSuccess('Scene has been reset! You can now try resolving again.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset scene')
    }
  }

  const handleRegenerateScene = async (sceneId: string) => {
    if (!confirm('Regenerate this scene\'s opening? This replaces the current text — only available before anyone has acted.')) {
      return
    }

    setError('')
    setSuccess('')
    setRegeneratingSceneId(sceneId)

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/scenes/${sceneId}/regenerate-intro`,
        { method: 'POST' }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to regenerate scene')
      }

      setSuccess('Scene regenerated.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate scene')
    } finally {
      setRegeneratingSceneId(null)
    }
  }

  const handleDeleteScene = async (sceneId: string) => {
    if (!confirm('Permanently delete this scene? This cannot be undone. Anything that already happened in it (stat changes, world effects, log entries) stays in the campaign — only the scene itself goes away.')) {
      return
    }

    setError('')
    setSuccess('')
    setDeletingSceneId(sceneId)

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/scenes/${sceneId}`,
        { method: 'DELETE' }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to delete scene')
      }

      setSuccess('Scene deleted.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete scene')
    } finally {
      setDeletingSceneId(null)
    }
  }

  const handleResumeScene = async (sceneId: string) => {
    setError('')
    setSuccess('')

    try {
      const response = await authenticatedFetch(
        `/api/campaigns/${campaignId}/scenes/${sceneId}/resume`,
        { method: 'POST' }
      )

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to resume scene')
      }

      setSuccess('Scene resumed.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resume scene')
    }
  }

  return {
    actionText, setActionText, submitting, askGmText, setAskGmText, askingGm, askGmError, resolving,
    startingScene, endingScene, regeneratingSceneId, deletingSceneId, showKeyboardShortcuts,
    setShowKeyboardShortcuts, enablingTurnOrder, endingTurnOrder, showSceneOptions, setShowSceneOptions,
    selectedSceneCharacters, setSelectedSceneCharacters, showInsufficientFunds, setShowInsufficientFunds,
    insufficientFundsDetails, handleEnableTurnOrder, handleEndTurnOrder, handleSubmitAction, handleAskGm,
    handleResolveScene, handleStartSplitPartyScenes, handleContinueStory, handleCharacterFocusedScene,
    toggleCharacterSelection, handleEndScene, handleGenerateSceneImage, handleResetScene,
    handleRegenerateScene, handleDeleteScene, handleResumeScene,
  }
}
