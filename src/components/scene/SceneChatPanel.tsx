// src/components/scene/SceneChatPanel.tsx
// Split out of story/page.tsx's sidebar — see CharacterSelectorPanel's
// header comment for why.

'use client'

import { playerName } from '@/lib/playerName'
import type { StoredUser } from '@/lib/clientAuth'
import type { StoryCharacter } from '@/lib/game/activeScene'
import ChatPanel from '@/components/chat/ChatPanel'

interface SceneChatPanelProps {
  currentScene: { id: string } | null
  user: StoredUser | null
  campaignId: string
  userCharacters: StoryCharacter[]
}

export function SceneChatPanel({ currentScene, user, campaignId, userCharacters }: SceneChatPanelProps) {
  if (!currentScene || !user) return null

  // ChatPanel is already a complete, self-styled card — no outer wrapper
  // here, to avoid the double card chrome the old ember theme had.
  return (
    <ChatPanel
      campaignId={campaignId}
      currentUserId={user.id}
      currentUserName={playerName(user)}
      userCharacters={userCharacters}
      sceneId={currentScene.id}
      icOnly={true}
    />
  )
}
