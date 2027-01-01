// The origin cards a player can choose from, for both character forms. One
// that somebody has just taken is still being replaced when the next player
// looks, so this looks again until the new card is in.

import { authenticatedFetch } from '@/lib/clientAuth'
import type { ArchetypeCard } from '@/lib/game/archetypeLoadout'

const EVERY_MS = 3_000
const LOOKS = 12

interface Found { archetypes: ArchetypeCard[]; coming: number }

async function look(url: string): Promise<Found | null> {
  try {
    const res = await authenticatedFetch(url)
    if (!res.ok) return null
    const data = await res.json()
    return { archetypes: data.archetypes ?? [], coming: data.coming ?? 0 }
  } catch {
    return null
  }
}

export const loadArchetypes = (campaignId: string) => look(`/api/campaigns/${campaignId}/archetypes`)

/**
 * Each time it has looked again, call `onCards` with what it found (nothing, if
 * the look failed) and whether another is still on its way. Returns what stops it.
 */
export function waitForCards(campaignId: string, coming: number, onCards: (cards: ArchetypeCard[], more: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const next = (left: number) => {
    timer = setTimeout(async () => {
      const found = await look(`/api/campaigns/${campaignId}/archetypes?waiting=1`)
      if (stopped) return
      const more = left > 1 && (found === null || found.coming > 0)
      onCards(found?.archetypes ?? [], more)
      if (more) next(left - 1)
    }, EVERY_MS)
  }
  if (coming > 0) next(LOOKS)
  return () => { stopped = true; clearTimeout(timer) }
}

/** The list with new cards put at the end. Cards already shown stay where they are, and as they are. */
export function addCards(shown: ArchetypeCard[], now: ArchetypeCard[]): ArchetypeCard[] {
  const added = now.filter((card) => !shown.some((s) => s.id === card.id))
  return added.length > 0 ? [...shown, ...added] : shown
}
