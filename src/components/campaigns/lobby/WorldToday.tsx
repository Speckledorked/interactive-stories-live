import Link from 'next/link'
import { ArrowRight, CloudSun, MessageCircle, Shield, Sparkles, Sun, Swords } from 'lucide-react'
import type { ChronicleGlance } from '@/lib/game/chronicleTypes'
import { describeThread, describeThreat, bandedStability } from '@/lib/game/entityStats'

const MAX_EVENTS = 3
const MAX_THREADS = 3

export interface WorldTodayEvent {
  id: string
  title: string
  visibility: string
}

export interface WorldTodayThread {
  id: string
  name: string
  currentTicks: number
  maxTicks: number
}

// What is happening in the world right now: the latest public events, the
// state of things from the last world turn (chronicleGlance), and the
// threads closest to breaking.
//
// An admin's payload also carries GM-only events, and an admin is usually
// playing too, so anything not PUBLIC is dropped here rather than spoiled.
export function WorldToday({
  campaignId,
  events,
  glance,
  threads,
  moment,
  className = '',
}: {
  campaignId: string
  events: WorldTodayEvent[]
  glance: ChronicleGlance | null
  threads: WorldTodayThread[]
  /** Season and time of day, e.g. "Spring morning". */
  moment?: string
  className?: string
}) {
  const worldHref = (type: string, entry?: string | null) =>
    `/campaigns/${campaignId}/world?type=${type}${entry ? `&entry=${encodeURIComponent(entry)}` : ''}`
  const logHref = `/campaigns/${campaignId}?tab=progression`

  const latest = events.filter((e) => e.visibility === 'PUBLIC').slice(0, MAX_EVENTS)
  const nearest = [...threads]
    .sort((a, b) => b.currentTicks / b.maxTicks - a.currentTicks / a.maxTicks)
    .slice(0, MAX_THREADS)

  // Optional on the saved JSON: older campaigns lack it until their next
  // world turn.
  const rumors = glance?.rumorCount ?? 0
  const conflictCount = glance?.activeConflictCount ?? 0
  const conflicts = glance?.conflicts ?? []
  const state = [
    glance?.weatherLabel && {
      icon: CloudSun,
      text: glance.weatherLabel,
      href: worldHref('LOCATION', glance.weatherLocationName),
    },
    glance?.topFaction && {
      icon: Shield,
      text: `${glance.topFaction.name}: ${glance.topFaction.plan || describeThreat(glance.topFaction.threatLevel)}`,
      href: worldHref('FACTION', glance.topFaction.name),
    },
    ...conflicts.map((text) => ({ icon: Swords, text, href: worldHref('FACTION') })),
    conflicts.length === 0 && conflictCount > 0 && {
      icon: Swords,
      text: conflictCount === 1 ? '1 active conflict' : `${conflictCount} active conflicts`,
      href: worldHref('FACTION'),
    },
    rumors > 0 && {
      icon: MessageCircle,
      text: glance?.latestRumor
        ? `Rumor: ${glance.latestRumor}`
        : rumors === 1 ? '1 rumor circulating' : `${rumors} rumors circulating`,
      href: logHref,
    },
  ].filter((item) => !!item)

  return (
    <aside className={`rounded-xl border border-myth-border bg-myth-surface p-5 ${className}`}>
      <h2 className="hidden items-center sm:flex gap-2 font-display text-lg font-semibold text-myth-ink">
        <Sun className="h-5 w-5 text-myth-gold" />
        The World Today
      </h2>
      {moment && <p className="mt-1 text-sm text-myth-ink-muted">{moment}</p>}

      {latest.length > 0 ? (
        <ul className="mt-4 space-y-3">
          {latest.map((event) => (
            <li key={event.id} className="flex gap-3 text-sm leading-snug text-myth-ink">
              <Sparkles className="mt-0.5 h-4 w-4 flex-shrink-0 text-myth-gold" />
              <span className="min-w-0 break-words">{event.title}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm italic text-myth-ink-faint">All quiet. Nothing has reached your ears yet.</p>
      )}

      {state.length > 0 && (
        <ul className="mt-3 border-t border-myth-border pt-2">
          {state.map(({ icon: Icon, text, href }) => (
            <li key={text}>
              <Link
                href={href}
                className="flex min-h-[44px] items-center gap-3 py-1.5 text-sm leading-snug text-myth-ink-muted transition-colors hover:text-myth-ink xl:min-h-[36px]"
              >
                <Icon className="h-4 w-4 flex-shrink-0 text-myth-accent" />
                <span className="line-clamp-3 min-w-0 break-words">{text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Link
        href={`/campaigns/${campaignId}/chronicle`}
        className="mt-1 inline-flex min-h-[44px] items-center gap-1.5 text-sm text-myth-accent hover:text-myth-accent-hover"
      >
        View full chronicle
        <ArrowRight className="h-3.5 w-3.5" />
      </Link>

      {nearest.length > 0 && (
        <div className="mt-2 border-t border-myth-border pt-4">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="font-display font-semibold text-myth-ink">Active Threads</h3>
            <span className="text-xs text-myth-accent">{threads.length} active</span>
          </div>
          <ul className="mt-3 space-y-4">
            {nearest.map((thread) => {
              const filled = (thread.currentTicks / thread.maxTicks) * 100
              return (
                <li key={thread.id}>
                  <Link href={worldHref('CLOCK', thread.name)} className="group block">
                    <p className="break-words text-sm text-myth-ink group-hover:text-myth-accent">{thread.name}</p>
                    {/* The bar sits at its band's midpoint, so it says no
                        more than the words under it. */}
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-myth-surface-sunken" aria-hidden>
                      <div className="h-full rounded-full bg-myth-accent" style={{ width: `${bandedStability(filled)}%` }} />
                    </div>
                    <p className="mt-1 text-xs text-myth-ink-muted">{describeThread(filled)}</p>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </aside>
  )
}
