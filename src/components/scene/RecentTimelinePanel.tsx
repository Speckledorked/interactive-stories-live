// src/components/scene/RecentTimelinePanel.tsx
// Split out of story/page.tsx's sidebar — see CharacterSelectorPanel's
// header comment for why.

'use client'

import type { TimelineEvent } from '@prisma/client'
import { useState } from 'react'
import { CollapsibleSidebarCard } from '@/components/scene/CollapsibleSidebarCard'
import { EntityStubModal } from '@/components/scene/EntityStubModal'

export type StoryEvent = Pick<TimelineEvent, 'id' | 'title' | 'summaryPublic' | 'turnNumber' | 'isOffscreen'>

interface RecentTimelinePanelProps {
  timeline: StoryEvent[] | undefined
  campaignId: string
}

export function RecentTimelinePanel({ timeline, campaignId }: RecentTimelinePanelProps) {
  const [selectedEvent, setSelectedEvent] = useState<StoryEvent | null>(null)

  if (!timeline || timeline.length === 0) return null

  return (
    <CollapsibleSidebarCard title="RECENT EVENTS">
      <CompactTimeline events={timeline.slice(0, 5)} onSelectEvent={setSelectedEvent} />

      <EntityStubModal
        isOpen={!!selectedEvent}
        onClose={() => setSelectedEvent(null)}
        eyebrow="Event"
        title={selectedEvent?.title || ''}
        meta={selectedEvent ? `Turn ${selectedEvent.turnNumber}` : undefined}
        body={selectedEvent?.summaryPublic || 'No summary recorded for this event.'}
        footerLinkHref={`/campaigns/${campaignId}/story-log`}
        footerLinkLabel="View full story log"
      />
    </CollapsibleSidebarCard>
  )
}

function CompactTimeline({ events, onSelectEvent }: { events: StoryEvent[]; onSelectEvent?: (event: StoryEvent) => void }) {
  return (
    <div className="space-y-2">
      {events.slice(0, 5).map((event, index) => (
        <button
          key={event.id}
          onClick={() => onSelectEvent?.(event)}
          disabled={!onSelectEvent}
          className="flex w-full items-start gap-2 rounded-lg p-2 hover:bg-myth-surface-sunken transition-colors text-left disabled:cursor-default"
        >
          <div className="w-2 h-2 mt-2 rounded-full bg-myth-accent flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-myth-ink truncate">{event.title}</p>
            <p className="font-mono text-xs text-myth-ink-faint">Turn {event.turnNumber}</p>
          </div>
        </button>
      ))}
      {events.length > 5 && (
        <p className="text-xs text-myth-ink-faint text-center pt-2">
          +{events.length - 5} more events
        </p>
      )}
    </div>
  )
}
