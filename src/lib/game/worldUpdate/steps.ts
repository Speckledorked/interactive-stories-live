// What an update can do to a world, in the order it is done. Import-free, so
// the browser can use it.

export const UPDATE_STEPS = ['lore', 'world', 'identity', 'moves', 'origins', 'map', 'voices', 'banner', 'portraits'] as const
export type UpdateStepKey = (typeof UPDATE_STEPS)[number]

export const STEP_LABELS: Record<UpdateStepKey, string> = {
  lore: 'Go back to the wiki for its most important pages',
  world: 'Fill the world in from its lore',
  identity: 'Use this world\'s own attributes and abilities',
  moves: 'Fit moves and world rules to the setting',
  origins: 'Add origin cards, ranks and themes',
  map: 'Draw the map from the world\'s real geography',
  voices: 'Give people their own way of speaking',
  banner: 'Paint the banner',
  portraits: 'Paint portraits',
}

export interface UpdateStep {
  key: UpdateStepKey
  state: 'waiting' | 'done' | 'failed'
  /** What came of it, or what went wrong, for the admin. */
  note?: string
  /** failed: could trying again work? */
  again?: boolean
  /** lore: the imports this step started and is waiting on. */
  imports?: string[]
  /** portraits: how far it has got. */
  sitters?: { left: Array<['character' | 'npc', string]>; painted: number; refused: number; failed: number }
}

export interface UpdateJobView {
  live: boolean
  steps: UpdateStep[]
  finishedAt: string | null
}

export interface WorldUpdateView {
  missing: UpdateStepKey[]
  /** Worth bringing up without being asked. */
  prompt: boolean
  /** The last update left something a retry could fix. */
  retry: boolean
  job: UpdateJobView | null
}
