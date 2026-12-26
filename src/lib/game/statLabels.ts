// src/lib/game/statLabels.ts
//
// What the five character stats are called when a campaign hasn't named
// them itself.
//
// Every campaign is supposed to generate its own names into
// Campaign.statLabels at creation, so its fiction says "Grit" or
// "Standing" rather than anything generic. When that generation fails the
// form fell back to the raw engine keys and their PbtA glosses — a player
// creating a character saw "Hard — aggressive and violent capability" and
// "Hot — charm, manipulation, and social power".
//
// That is the one thing this project's player-facing copy is not allowed
// to do, and it was not a rare edge case: of nine live campaigns, seven
// had no statLabels, because stat-label generation is an AI call and the
// API account had run out of credit. The fallback WAS the common path.
//
// So the fallback has to be presentable on its own. These names describe
// what each stat does without borrowing another game's vocabulary, and a
// campaign that generates its own still overrides them.

export interface StatLabel {
  label: string
  description: string
}

export type StatKey = 'cool' | 'hard' | 'hot' | 'sharp' | 'weird'

export const DEFAULT_STAT_LABELS: Record<StatKey, StatLabel> = {
  cool: {
    label: 'Composure',
    description: 'Holding steady when things come apart',
  },
  hard: {
    label: 'Force',
    description: 'Meeting a problem with violence, and meaning it',
  },
  hot: {
    label: 'Presence',
    description: 'Charm, pressure, and the weight you carry in a room',
  },
  sharp: {
    label: 'Insight',
    description: 'Noticing what matters and thinking it through',
  },
  weird: {
    label: 'Attunement',
    description: 'Your pull on whatever lies beneath the ordinary',
  },
}

export const STAT_KEYS: StatKey[] = ['cool', 'hard', 'hot', 'sharp', 'weird']

/**
 * The label and description to show for a stat: the campaign's own name
 * where it has one, otherwise a presentable default.
 *
 * Falls back per FIELD, not per stat, because a partially generated
 * statLabels payload would otherwise put a raw engine key on screen
 * beside its named siblings.
 */
export function statLabelFor(
  key: StatKey,
  statLabels: Partial<Record<StatKey, Partial<StatLabel>>> | null | undefined
): StatLabel {
  const custom = statLabels?.[key]
  const fallback = DEFAULT_STAT_LABELS[key]
  return {
    label: custom?.label?.trim() || fallback.label,
    description: custom?.description?.trim() || fallback.description,
  }
}
