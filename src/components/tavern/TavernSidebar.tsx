// Persistent left navigation for wide viewports (lg:+), mounted only for
// pages (see TavernHeader, which owns mounting this
// alongside TavernMobileMenu). Below lg:, this renders nothing.
//
// This is the *adaptation upward* of the mobile chrome, not the source
// of truth — the app is mobile-first (docs/design-system.md). The three
// groups below are the same three TavernMobileMenu uses, in the same
// order, with the same labels and icons, so there is one navigation
// vocabulary rather than two.
//
// The one deliberate difference: Overview/Story/Characters/Quests appear
// in the Campaign group here, because at lg:+ there is no bottom tab bar
// carrying them. On mobile those four are the bar, so the drawer omits
// them rather than listing them twice.

'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  Home,
  Compass,
  Scroll,
  MessageSquare,
  StickyNote,
  Map as MapIcon,
  Users,
  BookOpen,
  ShieldCheck,
  HelpCircle,
  ScrollText,
  Settings as SettingsIcon,
  LogOut,
  ChevronsUpDown,
  Swords,
  Landmark,
  Clock,
  Target,
} from 'lucide-react'
import { authenticatedFetch, logout } from '@/lib/clientAuth'
import { CompassMark } from '@/components/ui/compass-mark'

interface CampaignIdentity {
  title: string
  turnNumber: number
  heroImageUrl: string | null
}

interface NavLink {
  href: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  isActive: (pathname: string, tab: string | null) => boolean
}

export function TavernSidebar({
  campaignId,
  isAdmin = false,
}: {
  campaignId?: string
  isAdmin?: boolean
}) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const tab = searchParams.get('tab')
  const entityType = searchParams.get('type')

  const campaignHome = campaignId ? `/campaigns/${campaignId}` : null
  const isCampaignHome = campaignHome !== null && pathname === campaignHome

  // The current campaign, pinned below the nav list as the way to switch. One lightweight fetch on mount against the existing campaign
  // GET route (no new endpoint); silently renders nothing on failure,
  // same graceful-degradation convention as the lobby's own widgets.
  const [identity, setIdentity] = useState<CampaignIdentity | null>(null)
  useEffect(() => {
    if (!campaignId) {
      setIdentity(null)
      return
    }
    authenticatedFetch(`/api/campaigns/${campaignId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.campaign) return
        setIdentity({
          title: data.campaign.title,
          turnNumber: data.campaign.worldMeta?.currentTurnNumber ?? 0,
          heroImageUrl: data.campaign.heroImageStatus === 'READY' ? data.campaign.heroImageUrl : null,
        })
      })
      .catch(() => {})
  }, [campaignId])

  const globalLinks: NavLink[] = [
    // Not labelled "Home": /campaigns below already carries the Home icon
    // and is home for anyone mid-campaign. This is the front page — the
    // pitch, and the list of what has changed lately.
    { href: '/', label: 'MythOS', icon: Compass, isActive: (p) => p === '/' },
    { href: '/campaigns', label: 'All Campaigns', icon: Home, isActive: (p) => p === '/campaigns' },
  ]

  // The four the bottom tab bar carries on mobile. They only appear here
  // because at lg:+ that bar is hidden — see this file's header comment.
  const campaignPrimary: NavLink[] = campaignHome
    ? [
        { href: campaignHome, label: 'Overview', icon: Home, isActive: () => isCampaignHome && (!tab || tab === 'overview') },
        {
          href: `${campaignHome}/story`,
          label: 'Story',
          icon: BookOpen,
          isActive: (p) => p.startsWith(`${campaignHome}/story`) && !p.startsWith(`${campaignHome}/story-log`),
        },
        {
          href: `${campaignHome}/characters`,
          label: 'Characters',
          icon: Users,
          isActive: (p) => p.startsWith(`${campaignHome}/characters`),
        },
        {
          href: `${campaignHome}/quests`,
          label: 'Quests',
          icon: Target,
          isActive: (p) => p.startsWith(`${campaignHome}/quests`),
        },
      ]
    : []

  // Entity browsing lives on the wiki's `?type=` tabs today. Phase 5 of
  // the redesign splits that page into a Codex (lore) and a World browser
  // (live entities) and repoints these three at /world?type=…; the labels
  // and grouping here are already the ones that split expects. Kept
  // identical to TavernMobileMenu's World group.
  const worldLinks: NavLink[] = campaignHome
    ? [
        {
          href: `${campaignHome}/world?type=FACTION`,
          label: 'Factions',
          icon: Swords,
          isActive: (p) => p.startsWith(`${campaignHome}/world`) && entityType === 'FACTION',
        },
        {
          href: `${campaignHome}/world?type=LOCATION`,
          label: 'Locations',
          icon: Landmark,
          isActive: (p) => p.startsWith(`${campaignHome}/world`) && entityType === 'LOCATION',
        },
        {
          href: `${campaignHome}/world?type=CLOCK`,
          label: 'Threads',
          icon: Clock,
          isActive: (p) => p.startsWith(`${campaignHome}/world`) && entityType === 'CLOCK',
        },
        {
          href: `${campaignHome}?tab=maps`,
          label: 'Maps',
          icon: MapIcon,
          isActive: () => isCampaignHome && tab === 'maps',
        },
        {
          href: `${campaignHome}/wiki`,
          label: 'Codex',
          icon: BookOpen,
          isActive: (p) => p.startsWith(`${campaignHome}/wiki`) && entityType === null,
        },
      ]
    : []

  const campaignLinks: NavLink[] = campaignHome
    ? [
        {
          href: `${campaignHome}?tab=progression`,
          label: 'Story Log',
          icon: Scroll,
          isActive: () => isCampaignHome && tab === 'progression',
        },
        {
          href: `${campaignHome}?tab=chat`,
          label: 'Chat',
          icon: MessageSquare,
          isActive: () => isCampaignHome && tab === 'chat',
        },
        {
          href: `${campaignHome}?tab=notes`,
          label: 'Notes',
          icon: StickyNote,
          isActive: () => isCampaignHome && tab === 'notes',
        },
        ...(isAdmin
          ? [
              {
                href: `${campaignHome}/admin`,
                label: 'Admin',
                icon: ShieldCheck,
                isActive: (p: string) => p.startsWith(`${campaignHome}/admin`),
              },
            ]
          : []),
      ]
    : []

  const accountLinks: NavLink[] = [
    { href: '/friends', label: 'Friends', icon: Users, isActive: (p) => p === '/friends' },
    { href: '/settings', label: 'Settings', icon: SettingsIcon, isActive: (p) => p === '/settings' },
    { href: '/tutorial', label: 'Tutorial', icon: ScrollText, isActive: (p) => p === '/tutorial' },
    { href: '/help', label: 'Help & Documentation', icon: HelpCircle, isActive: (p) => p === '/help' },
  ]

  const renderLink = (link: NavLink) => {
    const active = link.isActive(pathname, tab)
    return (
      <Link
        key={link.href}
        href={link.href}
        // Inactive items carry a transparent rule of the same width so
        // nothing shifts horizontally when selection moves.
        className={`flex min-h-[40px] items-center gap-3 rounded-lg border-l-[3px] px-3 py-2 text-[15px] transition-colors ${
          active
            ? 'border-myth-accent bg-gradient-to-r from-myth-accent/25 to-myth-accent/5 font-medium text-myth-ink'
            : 'border-transparent text-myth-ink-muted hover:bg-myth-surface-sunken hover:text-myth-ink'
        }`}
      >
        <link.icon className={`h-[18px] w-[18px] flex-shrink-0 ${active ? 'text-myth-accent' : ''}`} />
        <span className="truncate">{link.label}</span>
      </Link>
    )
  }

  const renderSection = (label: string | null, group: NavLink[]) =>
    group.length === 0 ? null : (
      <div>
        {label && (
          <p className="mb-1 px-3 text-sm text-myth-ink-faint">{label}</p>
        )}
        <div className="space-y-0.5">{group.map(renderLink)}</div>
      </div>
    )

  return (
    <aside className="fixed left-0 top-0 bottom-0 z-30 hidden w-64 flex-col border-r border-myth-border bg-myth-surface lg:flex">
      <div className="flex flex-col items-center border-b border-myth-border px-4 pb-4 pt-5 text-myth-gold">
        <CompassMark className="h-12 w-12" />
        {/* It stays an <h1> for the outline; the anchor is inside it. */}
        <h1 className="mt-2 font-display text-2xl tracking-[0.08em]">
          <Link href="/" className="transition-opacity hover:opacity-80">
            MythOS
          </Link>
        </h1>
        {/* The tagline is context-dependent on purpose: inside a campaign
            this rail is the game-master console, and at account level it's
            the product's own line. */}
        <p className="text-[11px] tracking-[0.2em]">
          {campaignHome ? 'GAME MASTER' : 'THE WORLD REMEMBERS.'}
        </p>
      </div>

      <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {renderSection(null, campaignPrimary.length > 0 ? campaignPrimary : globalLinks)}
        {renderSection('World', worldLinks)}
        {renderSection('Campaign', campaignLinks)}

        {campaignPrimary.length > 0 && renderSection(null, globalLinks)}
        {renderSection('Account', accountLinks)}
      </nav>

      <div className="space-y-1 border-t border-myth-border p-3">
        {identity && (
          <Link
            href="/campaigns"
            aria-label={`${identity.title}. Switch campaign`}
            className="flex min-h-[52px] items-center gap-3 rounded-lg border border-myth-accent/50 bg-myth-surface-raised p-2 transition-colors hover:border-myth-accent"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- same convention as CampaignHero's banner. */}
            <img
              src={identity.heroImageUrl ?? '/images/lobby/default-banner.webp'}
              alt=""
              className="h-9 w-9 flex-shrink-0 rounded object-cover"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-sm font-semibold text-myth-ink">{identity.title}</span>
              <span className="block text-xs text-myth-ink-muted">Turn {identity.turnNumber}</span>
            </span>
            <ChevronsUpDown className="h-4 w-4 flex-shrink-0 text-myth-ink-muted" />
          </Link>
        )}
        <button
          onClick={() => logout()}
          className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-myth-danger transition-colors hover:bg-myth-danger/10"
        >
          <LogOut className="h-4 w-4 flex-shrink-0" />
          <span>Log Out</span>
        </button>
      </div>
    </aside>
  )
}
