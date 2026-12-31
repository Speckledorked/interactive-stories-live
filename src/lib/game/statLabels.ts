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

/**
 * A setting's own attributes are however many it says they are. The engine
 * always rolls on five, so where a setting has fewer, one of its attributes
 * does the work of two: the spare key names the key it is `foldedInto`, is
 * never shown, and never holds points of its own.
 */
export interface StoredStatLabel extends StatLabel {
  /** The lore page the name was taken from. Absent when it was made up. */
  from?: string
  foldedInto?: StatKey
}
export type StoredStatLabels = Partial<Record<StatKey, Partial<StoredStatLabel>>>

const stored = (statLabels: unknown): StoredStatLabels =>
  statLabels && typeof statLabels === 'object' && !Array.isArray(statLabels) ? (statLabels as StoredStatLabels) : {}

/** The key a roll on `key` is really made with. */
export function governingStat(key: string, statLabels: unknown): StatKey {
  const known = STAT_KEYS.includes(key as StatKey) ? (key as StatKey) : 'cool'
  const into = stored(statLabels)[known]?.foldedInto
  return into && into !== known && STAT_KEYS.includes(into) ? into : known
}

/** The attributes a character in this world has, in display order. */
export const shownStats = (statLabels: unknown): StatKey[] => STAT_KEYS.filter((key) => governingStat(key, statLabels) === key)

/** Add up anything kept per key under the keys that are really used. */
export function gatherStats(values: Record<string, unknown> | null | undefined, statLabels: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(values ?? {})) {
    if (!STAT_KEYS.includes(key as StatKey) || !Number.isFinite(Number(value))) continue
    const into = governingStat(key, statLabels)
    out[into] = (out[into] ?? 0) + Number(value)
  }
  return out
}

/**
 * A character's stats under this world's attributes. No point is won or
 * lost: what would push one past its limit goes to the weakest, and a
 * weakness past the floor is made up by the strongest.
 */
export function foldStats(stats: Record<string, number>, statLabels: unknown, starting = false): Record<string, number> {
  const shown = shownStats(statLabels)
  const held = gatherStats(stats, statLabels)
  const out = Object.fromEntries(shown.map((key) => [key, held[key] ?? 0]))
  if (!Object.keys(stats).some((key) => governingStat(key, statLabels) !== key)) return out
  const floor = starting ? -1 : -2
  const order = (dir: 1 | -1) => [...shown].sort((a, b) => dir * (out[a] - out[b]))
  for (let i = 0; i < 40; i++) {
    const [top, second] = order(-1)
    const low = order(1)[0]
    const over = out[top] > (starting ? 2 : 3) ? top : starting && out[second] > 1 ? second : null
    if (over) { out[over]--; out[low]++ } else if (out[low] < floor) { out[low]++; out[top]-- } else break
  }
  return out
}

const GOVERNS: Record<StatKey, string> = {
  cool: 'nerve/composure', hard: 'force/violence', hot: 'charm/manipulation', sharp: 'perception/wits', weird: 'the strange/supernatural',
}

/** The attributes as a prompt lists them: key, this world's name, what it covers. */
export function statsForPrompt(statLabels: unknown): string {
  const labels = stored(statLabels)
  return shownStats(statLabels).map((key) => {
    const covers = STAT_KEYS.filter((k) => governingStat(k, statLabels) === key).map((k) => GOVERNS[k]).join('; ')
    const name = labels[key]?.label?.trim()
    return `${key} (${name ? `called "${name}" here: ` : ''}${covers})`
  }).join(', ')
}

/** A character's stats under this world's names for them. */
export const nameStats = (stats: Record<string, number> | null | undefined, statLabels: unknown): Record<string, number> =>
  Object.fromEntries(Object.entries(gatherStats(stats, statLabels)).map(([key, value]) => [statLabelFor(key as StatKey, stored(statLabels)).label, value]))
