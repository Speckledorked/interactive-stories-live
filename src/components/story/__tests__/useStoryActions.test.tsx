// src/components/story/__tests__/useStoryActions.test.tsx
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const registered: Record<string, () => void> = {}
const shortcuts: { onSubmitAction?: () => void } = {}
const sent = vi.fn()

vi.mock('@/contexts/CommandPaletteContext', () => {
  const palette = { setContext: () => {}, registerAction: (name: string, run: () => void) => { registered[name] = run } }
  return { useCommandPalette: () => palette }
})
vi.mock('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: (props: object) => { Object.assign(shortcuts, props) } }))
vi.mock('@/lib/clientAuth', () => ({
  authenticatedFetch: async (url: string, init: { body: string }) => {
    sent(url, JSON.parse(init.body))
    return { ok: true, json: async () => ({}) }
  },
}))

import { useStoryActions } from '../useStoryActions'
import type { Story } from '../useStory'

const elsewhere = { id: 'elsewhere' }
const here = { id: 'here' }
const nothing = () => {}
// Two scenes at once, and the second is the one on the screen.
const story = {
  router: { push: nothing }, campaignId: 'c', campaign: null, activeScenes: [elsewhere, here], currentScene: here,
  selectedCharacterId: 'me', isAdmin: false, placeGroups: [],
  setError: nothing, setSuccess: nothing, setGeneratingImageFor: nothing, setImageGenError: nothing, setSceneTurnInfo: nothing,
  loadData: async () => {}, loadTurnInfo: async () => {},
} as unknown as Story

describe('submitting without the button (#665)', () => {
  beforeEach(() => sent.mockClear())

  it.each([
    ['the command palette', () => registered['submit-action']()],
    ['the keyboard', () => shortcuts.onSubmitAction!()],
  ])('%s sends what is typed now, to the scene on the screen', async (_from, submit) => {
    const { result } = renderHook(() => useStoryActions(story))
    act(() => result.current.setActionText({ here: 'I open', elsewhere: 'an old draft' }))
    act(() => result.current.setActionText({ here: 'I open the door', elsewhere: 'an old draft' }))
    await act(async () => submit())
    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent.mock.calls[0][1]).toMatchObject({ sceneId: 'here', actionText: 'I open the door' })
  })
})
