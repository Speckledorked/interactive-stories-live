'use client'

import Link from 'next/link'
import { CollapsibleSidebarCard } from '@/components/scene/CollapsibleSidebarCard'
import { buttonClasses } from '@/components/ui/button'

/** The living map is drawn on the Map tab. The story rail is too narrow
 *  for it, so this card is the way there without leaving the scene. */
export function WorldMapPanel({ campaignId }: { campaignId: string }) {
  return (
    <CollapsibleSidebarCard title="THE WORLD" defaultOpen={false}>
      <p className="text-sm text-myth-ink-muted">
        The world as your character knows it: who holds what, who is there, and what has lately changed.
      </p>
      <Link
        href={`/campaigns/${campaignId}?tab=maps`}
        className={`${buttonClasses({ variant: 'secondary', size: 'sm' })} mt-3`}
      >
        Open the world map
      </Link>
    </CollapsibleSidebarCard>
  )
}
