import Link from 'next/link'
import { ArrowRight, Castle, Hourglass, MapPin, Scroll, Users } from 'lucide-react'
import { SectionHeader } from '@/components/ui/section-header'
import { resolveWorldTurnHours } from '@/lib/game/tick/pacing'
import { describeWorldTurnApproach } from '@/lib/game/entityStats'

// The size of the world at a glance: what the party has met and found, how
// close the world is to moving, and the way to the map. What is HAPPENING
// in the world is WorldToday's job.
//
// Every tile links somewhere real. Two columns on a phone rather than a
// horizontal scroller, which would hide tiles most people never swipe to.
function GlanceTile({
  icon: Icon,
  value,
  label,
  href,
}: {
  icon: React.ComponentType<{ className?: string }>
  value: string
  label: string
  href: string
}) {
  return (
    <Link
      href={href}
      className="flex min-h-[76px] items-center gap-3 rounded-xl border border-myth-border bg-myth-surface-raised p-3 transition-colors hover:border-myth-border-strong sm:p-4"
    >
      <Icon className="h-7 w-7 flex-shrink-0 text-myth-accent" />
      <div className="min-w-0">
        <p className={`font-display font-semibold leading-tight text-myth-ink ${value.length > 4 ? 'text-base' : 'text-xl'}`}>{value}</p>
        <p className="text-xs text-myth-ink-muted">{label}</p>
      </div>
    </Link>
  )
}

export function WorldGlance({
  campaignId,
  counts,
  turnNumber,
  hoursSinceWorldTurn,
  worldTurnHours,
}: {
  campaignId: string
  counts: { npcs: number; factions: number; locations: number; threads: number }
  turnNumber: number
  hoursSinceWorldTurn: number
  worldTurnHours: number | null
}) {
  const worldHref = (type: string) => `/campaigns/${campaignId}/world?type=${type}`
  const approach = hoursSinceWorldTurn / resolveWorldTurnHours({ worldTurnHours })

  return (
    <div className="space-y-3">
      <SectionHeader as="h2" title="Your World at a Glance" description={`As of Turn ${turnNumber}`} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <GlanceTile icon={Users} value={String(counts.npcs)} label="People known" href={worldHref('NPC')} />
        <GlanceTile icon={Castle} value={String(counts.factions)} label="Factions" href={worldHref('FACTION')} />
        <GlanceTile icon={MapPin} value={String(counts.locations)} label="Locations" href={worldHref('LOCATION')} />
        <GlanceTile icon={Scroll} value={String(counts.threads)} label="Active threads" href={worldHref('CLOCK')} />
        <GlanceTile
          icon={Hourglass}
          value={describeWorldTurnApproach(approach)}
          label="The world moves"
          href={`/campaigns/${campaignId}/chronicle`}
        />
        <Link
          href={`/campaigns/${campaignId}?tab=maps`}
          data-theme="dark"
          className="group relative flex min-h-[76px] items-end overflow-hidden rounded-xl border border-myth-gold/60 p-3 transition-colors hover:border-myth-gold"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- small bundled asset, already sized for this tile. */}
          <img src="/images/lobby/map.webp" alt="" className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-t from-myth-canvas via-myth-canvas/60 to-transparent" />
          <span className="relative flex w-full items-center justify-between gap-2 text-sm font-medium text-myth-ink">
            Explore the Map
            <ArrowRight className="h-4 w-4 flex-shrink-0 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      </div>
    </div>
  )
}
