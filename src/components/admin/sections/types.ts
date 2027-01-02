// What the campaign admin screen holds of each thing it edits.

export interface Campaign {
  id: string
  title: string
  description: string | null
  universe: string | null
  aiSystemPrompt: string
  initialWorldSeed: string
  contentModerationLevel: string
  playStyle?: string
  openingQuest?: boolean
  corruptionTheme?: unknown
  scenes?: unknown[]
  worldMeta?: {
    currentTurnNumber: number
    currentInGameDate: string | null
    hoursSinceWorldTurn: number
    worldTurnHours: number | null
    lastRealTimeTickAt: string | null
  } | null
}

export interface NPC {
  id: string
  name: string
  description: string
  currentLocation: string
  goals: string
  voice: string | null
  relationship: string
  isAlive: boolean
  importance: number
  gmNotes: string
  factionId: string | null
  factionRole: string | null
  isDiscovered: boolean
}

export interface Faction {
  id: string
  name: string
  description: string
  goals: string
  goal: string
  archetype: string
  resources: number
  influence: number
  currentPlan: string
  threatLevel: number
  gmNotes: string
  isActive: boolean
  leaderCharacterId: string | null
  isDiscovered: boolean
  relationships?: Record<string, { type: 'RIVAL' | 'ALLY'; since: number }> | null
}

export interface Location {
  id: string
  name: string
  description: string | null
  locationType: string | null
  gmNotes: string | null
  ownerFactionId: string | null
  isDiscovered: boolean
}

export interface Clock {
  id: string
  name: string
  description: string | null
  currentTicks: number
  maxTicks: number
  category: string | null
  isHidden: boolean
  consequence: string | null
  gmNotes: string | null
}

export interface Member {
  id: string
  role: 'ADMIN' | 'PLAYER'
  joinedAt: string
  user: {
    id: string
    name: string | null
    createdAt: string
  }
  characterName: string | null
  _count: {
    characters: number
  }
}
