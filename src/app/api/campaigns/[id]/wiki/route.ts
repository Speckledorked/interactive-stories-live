import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { UserRole } from '@prisma/client'
import { visibleTo } from '@/lib/api/visibility'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { summarizeNpcRelationship, type NpcRelationshipValues } from '@/lib/game/npcRelationship'
import { deriveConditionTags } from '@/lib/game/tick/locationConditionTick'
import { band } from '@/lib/game/tick/types'
import { supplyOf, tellShortage } from '@/lib/game/scarcity'
import { roadsClosed } from '@/lib/game/terrain'
import { factionStatsFor, locationStatsFor, type EntityStats } from '@/lib/game/entityStats'
import { asBelieved, onlyKnown, placesKnownTo, type Beliefs } from '@/lib/game/placeKnowledge'
import { portraitState } from '@/lib/game/portraitTypes'
import { TIE_INCLUDE, npcTies } from '@/lib/game/tieGraph'
import {
  npcConnectionsFor,
  factionConnectionsFor,
  locationConnectionsFor,
  type EntityConnections,
  type TieKind,
} from '@/lib/game/entityConnections'

/**
 * How many recent flight destinations one location's card shows.
 *
 * This was a campaign-wide `take: 50` applied BEFORE the per-location
 * filter, which was the wrong shape: migrationTick writes one row per
 * fleeing group per turn, so in a campaign with a dozen locations the
 * fifty newest rows cluster on whichever places are currently emptying
 * and every other location silently lost its "Leaving for" line. Which
 * ones lost it was also arbitrary, since the sort had no tiebreak.
 *
 * Bounded per location instead, via a grouped query (see below), so the
 * bound means what the card means.
 */
const FLIGHT_DESTINATIONS_PER_LOCATION = 4

// Fog of war: WikiEntry rows are matched to their source entity by name, not
// a real FK, so there's no isDiscovered column to filter on directly here.
// Cross-reference against the currently-visible NPC/Faction/Location/Clock
// names instead (isDiscovered for the first three, isHidden for clocks).
// ITEM/QUEST/LORE/CUSTOM have no corresponding visibility flag and pass
// through untouched. This is defense in depth on top of the write-side
// gating in sceneResolver.ts/wikiSync.ts, covering the case where an entity
// got a wiki entry while visible and was later re-hidden.

// The reverse direction matters too: entities that exist and are visible but
// have never been WRITTEN about (wiki sync only fires when a scene resolution
// touches an entity, so world-generation factions/locations start entry-less).
// The campaign overview counts those live entities and links here, so without
// stubs the wiki says "2 factions" and shows none. visibleEntityStubs()
// synthesizes read-only entries for them, using the same admin-aware
// visibility filters as the campaign GET so the counts line up exactly.
async function filterDiscoveredEntries<T extends { entryType: string; name: string }>(
  campaignId: string,
  entries: T[],
  known: Beliefs | null
): Promise<T[]> {
  const [discoveredNpcs, discoveredFactions, discoveredLocations, visibleClocks] = await Promise.all([
    // Deliberately player-scoped even for an admin: this index decides
    // which names inside wiki PROSE become links, and a link to something
    // undiscovered would reveal it exists. Passing a non-admin role here is
    // the point, not an oversight.
    prisma.nPC.findMany({ where: { campaignId, ...visibleTo('npc', null) }, select: { name: true } }),
    prisma.faction.findMany({ where: { campaignId, ...visibleTo('faction', null) }, select: { name: true } }),
    prisma.location.findMany({ where: { campaignId, ...visibleTo('location', null), ...onlyKnown(known) }, select: { name: true } }),
    prisma.clock.findMany({ where: { campaignId, ...visibleTo('clock', null) }, select: { name: true } }),
  ])

  const npcNames = new Set(discoveredNpcs.map((n) => n.name))
  const factionNames = new Set(discoveredFactions.map((f) => f.name))
  const locationNames = new Set(discoveredLocations.map((l) => l.name))
  const clockNames = new Set(visibleClocks.map((c) => c.name))

  return entries.filter((entry) => {
    if (entry.entryType === 'NPC') return npcNames.has(entry.name)
    if (entry.entryType === 'FACTION') return factionNames.has(entry.name)
    if (entry.entryType === 'LOCATION') return locationNames.has(entry.name)
    if (entry.entryType === 'CLOCK') return clockNames.has(entry.name)
    return true
  })
}

const ENTITY_STUB_FIELDS = {
  id: true,
  name: true,
  description: true,
  createdAt: true,
  updatedAt: true,
} as const

function toStubEntry(
  campaignId: string,
  entryType: string,
  row: { id: string; name: string; description: string | null; createdAt: Date; updatedAt: Date }
) {
  const summary =
    row.description && row.description.length > 200
      ? row.description.slice(0, 197) + '…'
      : row.description || 'Known to exist — the chronicle has nothing on record yet.'
  return {
    id: `${entryType.toLowerCase()}-stub-${row.id}`,
    campaignId,
    entryType,
    name: row.name,
    summary,
    description: row.description || 'Nothing recorded yet. Entries fill in as the story touches them.',
    tags: [] as string[],
    aliases: [] as string[],
    imageUrl: null,
    importance: 'normal',
    lastSeenTurn: null,
    changelog: [] as unknown[],
    relatedEntries: [] as unknown[],
    createdBy: 'world',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Read-only stub entries for visible entities no scene has written about
 * yet. Visibility filters intentionally mirror the campaign GET
 * (api/campaigns/[id]/route.ts) — that's where the overview counts that
 * link here come from. gmNotes never enters the stub (only name +
 * description are selected).
 */
async function visibleEntityStubs(
  campaignId: string,
  isAdmin: boolean,
  known: Beliefs | null,
  requestedType: string | null,
  existingEntries: Array<{ entryType: string; name: string }>
) {
  const wanted = (type: string) => !requestedType || requestedType === type
  // #94: one gate, four models, and the clock's inverted polarity handled
  // by the helper rather than by a second ternary here.
  const role = isAdmin ? 'ADMIN' : 'PLAYER'

  const [npcs, factions, locations, clocks] = await Promise.all([
    wanted('NPC')
      ? prisma.nPC.findMany({ where: { campaignId, ...visibleTo('npc', role) }, select: ENTITY_STUB_FIELDS })
      : [],
    wanted('FACTION')
      ? prisma.faction.findMany({ where: { campaignId, ...visibleTo('faction', role) }, select: ENTITY_STUB_FIELDS })
      : [],
    wanted('LOCATION')
      ? prisma.location.findMany({ where: { campaignId, ...visibleTo('location', role), ...onlyKnown(known) }, select: ENTITY_STUB_FIELDS })
      : [],
    wanted('CLOCK')
      ? prisma.clock.findMany({
          where: { campaignId, ...visibleTo('clock', role) },
          select: ENTITY_STUB_FIELDS,
        })
      : [],
  ])

  const covered = new Set(existingEntries.map((e) => `${e.entryType}:${e.name.toLowerCase()}`))
  const stubs = [
    ...npcs.map((r) => toStubEntry(campaignId, 'NPC', r)),
    ...factions.map((r) => toStubEntry(campaignId, 'FACTION', r)),
    ...locations.map((r) => toStubEntry(campaignId, 'LOCATION', r)),
    ...clocks.map((r) => toStubEntry(campaignId, 'CLOCK', r)),
  ].filter((s) => !covered.has(`${s.entryType}:${s.name.toLowerCase()}`))
  stubs.sort((a, b) => a.name.localeCompare(b.name))
  return stubs
}

/**
 * Attaches `myStanding: string[]` to every NPC-type entry — diegetic labels
 * (never numbers) drawn from the REQUESTING USER's own character, not a
 * shared campaign-wide value. This is what makes the wiki's NPC page
 * genuinely per-viewer: two different players looking at the same NPC can
 * see different labels, because each reads their own Character.relationships
 * blob (see worldUpdaters/characters.ts's relationship_changes handling).
 *
 * WikiEntry rows (and the synthetic stubs above) are matched to their real
 * NPC row by name, same as the fog-of-war filter above — there's no FK to
 * follow directly. Safe since Phase 1b added real case-insensitive
 * uniqueness on (campaignId, name) for NPCs.
 *
 * No-ops entirely (zero extra queries) when the requested type excludes
 * NPCs, and degrades to an empty array per entry when the user has no
 * character in this campaign yet.
 */
async function attachMyNpcStanding<T extends { entryType: string; name: string }>(
  campaignId: string,
  userId: string,
  entries: T[]
): Promise<Array<T & { myStanding?: string[] }>> {
  if (!entries.some((e) => e.entryType === 'NPC')) return entries

  const [npcs, myCharacter] = await Promise.all([
    prisma.nPC.findMany({ where: { campaignId }, select: { id: true, name: true } }),
    prisma.character.findFirst({
      where: { campaignId, userId, isAlive: true },
      select: { relationships: true },
    }),
  ])

  const npcIdByName = new Map(npcs.map((n) => [n.name.toLowerCase(), n.id]))
  const relationships = (myCharacter?.relationships as Record<string, NpcRelationshipValues> | null) || {}

  return entries.map((entry) => {
    if (entry.entryType !== 'NPC') return entry
    const npcId = npcIdByName.get(entry.name.toLowerCase())
    const myStanding = npcId ? summarizeNpcRelationship(relationships[npcId]) : []
    return { ...entry, myStanding }
  })
}

/**
 * Attaches `stats: EntityStats` to FACTION / LOCATION / CLOCK entries —
 * the live numbers the world tick moves each turn, which is the whole
 * point of the /world browser as distinct from the Codex.
 *
 * Matched to the real row by name, same as the fog-of-war filter and the
 * NPC standing enrichment above; there's no FK to follow. Phase 1b's
 * case-insensitive uniqueness on (campaignId, name) is what makes that
 * safe for factions, and Location has had @@unique([campaignId, name])
 * all along.
 *
 * Two things this deliberately does NOT do:
 *   - It never selects gmNotes, or any field beyond the specific stats
 *     rendered on a card.
 *   - It re-runs the role-aware visibility filter rather than trusting
 *     that the caller already filtered. The entries are filtered by then,
 *     so this is redundant — but a stat row is exactly the kind of thing
 *     a later refactor could start attaching before filtering, and the
 *     cost is one predicate on a query already being made.
 *
 * Skips each query entirely when the requested type excludes it, so the
 * NPC and Codex tabs pay nothing for this.
 */
async function attachEntityStats<T extends { entryType: string; name: string }>(
  campaignId: string,
  isAdmin: boolean,
  known: Beliefs | null,
  entries: T[]
): Promise<Array<T & { stats?: EntityStats }>> {
  const present = (type: string) => entries.some((e) => e.entryType === type)
  if (!present('FACTION') && !present('LOCATION') && !present('CLOCK')) return entries

  const role = isAdmin ? 'ADMIN' : 'PLAYER'
  const [factions, locations, clocks] = await Promise.all([
    present('FACTION')
      ? prisma.faction.findMany({
          where: { campaignId, ...visibleTo('faction', role) },
          // #389: influence/military are not selected at all — not
          // rendered, not banded, not sent.
          select: { name: true, threatLevel: true, stability: true, isActive: true },
        })
      : [],
    present('LOCATION')
      ? prisma.location.findMany({
          where: { campaignId, ...visibleTo('location', role), ...onlyKnown(known) },
          select: { id: true, name: true, conditionScore: true, isContested: true, weather: true, weatherSeverity: true },
        })
      : [],
    present('CLOCK')
      ? prisma.clock.findMany({
          where: { campaignId, ...visibleTo('clock', role) },
          select: { name: true, currentTicks: true, maxTicks: true, category: true },
        })
      : [],
  ])

  const factionByName = new Map(factions.map((f) => [f.name.toLowerCase(), f]))
  const locationByName = new Map(locations.map((l) => [l.name.toLowerCase(), asBelieved(l, known)]))
  const clockByName = new Map(clocks.map((c) => [c.name.toLowerCase(), c]))

  return entries.map((entry) => {
    const key = entry.name.toLowerCase()
    if (entry.entryType === 'FACTION') {
      const f = factionByName.get(key)
      // #389: banded for a PLAYER, exact for an ADMIN. influence and
      // military are gone entirely — EntityStatRow renders only Threat and
      // Stability, so they were pure over-fetch in the JSON on top of
      // being a precision leak.
      return f ? { ...entry, stats: factionStatsFor(role, f) } : entry
    }
    if (entry.entryType === 'LOCATION') {
      const l = locationByName.get(key)
      return l
        ? {
            ...entry,
            stats: locationStatsFor(role, {
              conditionScore: l.conditionScore,
              // Derived by the same helper the tick uses, so the card can
              // never disagree with the simulation about what "RUINED"
              // means (see locationConditionTick.ts).
              conditionTags: deriveConditionTags(l.conditionScore, l.isContested),
              weather: l.weather,
              weatherSeverity: l.weatherSeverity,
            }),
          }
        : entry
    }
    if (entry.entryType === 'CLOCK') {
      const c = clockByName.get(key)
      return c
        ? {
            ...entry,
            stats: {
              kind: 'CLOCK' as const,
              currentTicks: c.currentTicks,
              maxTicks: c.maxTicks,
              category: c.category,
            },
          }
        : entry
    }
    return entry
  })
}

/**
 * Attaches `connections: EntityConnections` to NPC / FACTION / LOCATION
 * entries — the relational state the tick moves each turn, which until
 * #521 had no route and no component anywhere: NpcTie, FactionDebt,
 * SupplyRoute and PopulationFlightEvent.
 *
 * Mirrors attachEntityStats above in every structural respect — matched to
 * the real row by name, re-runs the role-aware visibility filter rather
 * than trusting the caller, never selects gmNotes, and skips each query
 * entirely when the requested type excludes it.
 *
 * The fog pass here is doubled on purpose, and it is the part worth
 * reading twice. These are EDGES, so an entry surviving the filter says
 * nothing about the thing at the other end: a discovered NPC can be allied
 * to one the party has never met, and a discovered location can be
 * supplied from a hidden one. Every far endpoint is resolved through a
 * visible-name index and dropped when it misses — see entityConnections.ts
 * on why dropped rather than anonymised.
 */
async function attachEntityConnections<T extends { entryType: string; name: string }>(
  campaignId: string,
  isAdmin: boolean,
  known: Beliefs | null,
  entries: T[]
): Promise<Array<T & { connections?: EntityConnections }>> {
  const present = (type: string) => entries.some((e) => e.entryType === type)
  if (!present('NPC') && !present('FACTION') && !present('LOCATION')) return entries

  const role = isAdmin ? 'ADMIN' : 'PLAYER'

  const [npcs, factions, locations] = await Promise.all([
    present('NPC')
      ? prisma.nPC.findMany({
          where: { campaignId, ...visibleTo('npc', role) },
          select: { id: true, name: true, ...TIE_INCLUDE },
        })
      : [],
    present('FACTION')
      ? prisma.faction.findMany({
          where: { campaignId, ...visibleTo('faction', role) },
          select: { id: true, name: true, laws: { where: { turnRepealed: null }, select: { kind: true }, orderBy: { turnEnacted: 'asc' } } },
        })
      : [],
    present('LOCATION')
      ? prisma.location.findMany({
          where: { campaignId, ...visibleTo('location', role), ...onlyKnown(known) },
          select: {
            id: true, name: true, resourceSlots: true, conditionScore: true, isContested: true, ownerFactionId: true,
            weather: true, weatherSeverity: true, terrain: true, ownerFaction: { select: { name: true, resources: true, isDiscovered: true, isActive: true } },
          },
        })
      : [],
  ])

  // Visible-name indexes for the FAR end of every edge.
  const npcNameById = new Map(npcs.map((n) => [n.id, n.name]))
  const factionNameById = new Map(factions.map((f) => [f.id, f.name]))
  const locationNameById = new Map(locations.map((l) => [l.id, l.name]))

  const factionIds = factions.map((f) => f.id)
  const locationIds = locations.map((l) => l.id)

  const [debts, routes, flights, meta] = await Promise.all([
    // Only OUTSTANDING: a settled debt is history, and the card is about
    // where a faction stands now. economyTick zeroes the amount and flips
    // the status together, so filtering on status is the stable predicate.
    factionIds.length > 0
      ? prisma.factionDebt.findMany({
          where: {
            campaignId,
            status: 'OUTSTANDING',
            // Either end must be visible for the row to be worth loading;
            // the shaping function then drops it unless BOTH are.
            OR: [
              { debtorFactionId: { in: factionIds } },
              { creditorFactionId: { in: factionIds } },
            ],
          },
          select: { creditorFactionId: true, debtorFactionId: true, amount: true },
        })
      : [],
    locationIds.length > 0
      ? prisma.supplyRoute.findMany({
          where: {
            campaignId,
            OR: [{ fromLocationId: { in: locationIds } }, { toLocationId: { in: locationIds } }],
          },
          select: { id: true, fromLocationId: true, toLocationId: true, isBlockaded: true },
        })
      : [],
    // Grouped by (origin, destination) rather than taken as raw rows.
    //
    // The card asks "where are people going", which is a set of
    // destinations, not a list of events — and grouping is what lets the
    // bound be per location. `_max.turnNumber` is the recency key the
    // sort needs; the group itself collapses the repeat rows that
    // migrationTick writes turn after turn for the same route, which the
    // shaping function was de-duplicating in memory anyway.
    locationIds.length > 0
      ? prisma.populationFlightEvent.groupBy({
          by: ['fromLocationId', 'toLocationId'],
          where: { campaignId, fromLocationId: { in: locationIds } },
          _max: { turnNumber: true },
          // toLocationName is deliberately not grouped on. The row
          // denormalizes it at write time, when the place may have been
          // visible, so the destination is resolved through the fog index
          // instead — see entityConnections.ts. Selecting a name nothing
          // may render is how it ends up rendered.
          orderBy: { _max: { turnNumber: 'desc' } },
        })
      : [],
    locationIds.length > 0 ? prisma.worldMeta.findUnique({ where: { campaignId }, select: { simulationTurn: true } }) : null,
  ])

  const npcByName = new Map(npcs.map((n) => [n.name.toLowerCase(), n]))
  const factionByName = new Map(factions.map((f) => [f.name.toLowerCase(), f]))
  const locationByName = new Map(locations.map((l) => [l.name.toLowerCase(), l]))

  const locationById = new Map(locations.map((l) => [l.id, l]))
  /** What this place is short of, from what the reader knows of it. */
  const shortageAt = (place: (typeof locations)[number], mine: typeof routes) => {
    // How a ruler's stores stand is plain only to somebody who is there now.
    const there = !known || (known.get(place.id)?.asOfTurn ?? -1) >= (meta?.simulationTurn ?? 0)
    const holder = there && place.ownerFaction?.isActive && band(place.ownerFaction.resources) === 'LOW' ? place.ownerFaction : null
    const inflows = mine.map((r) => {
      const from = locationById.get(r.fromLocationId === place.id ? r.toLocationId : r.fromLocationId) ?? null
      return { from, shut: r.isBlockaded ? 'STOPPED' as const : roadsClosed(place) || (from && roadsClosed(from)) ? 'WEATHER' as const : null }
    })
    return tellShortage(supplyOf(asBelieved(place, known), inflows, holder && (holder.isDiscovered ? holder.name : 'whoever rules it')))
  }

  return entries.map((entry) => {
    const key = entry.name.toLowerCase()

    if (entry.entryType === 'NPC') {
      const npc = npcByName.get(key)
      if (!npc) return entry
      // npcTies() is tieGraph's own per-node projection — the NPC
      // counterpart of the factionTies() the factions route already uses,
      // written for #373 and until now called only by the prompt builder.
      const ties = Object.entries(npcTies(npc)).map(([otherId, tie]) => ({
        otherId,
        type: tie.type as TieKind,
      }))
      return { ...entry, connections: npcConnectionsFor(ties, npcNameById) }
    }

    if (entry.entryType === 'FACTION') {
      const faction = factionByName.get(key)
      if (!faction) return entry
      return {
        ...entry,
        connections: factionConnectionsFor(role, faction.id, debts, factionNameById, faction.laws?.map((l) => l.kind)),
      }
    }

    if (entry.entryType === 'LOCATION') {
      const location = locationByName.get(key)
      if (!location) return entry
      // A player sees a blockade or a flight only once word of it is out.
      const belief = known?.get(location.id)
      const mine = routes.filter(
        (r) => r.fromLocationId === location.id || r.toLocationId === location.id
      ).map((r) => (known ? { ...r, isBlockaded: !!belief?.shutRoutes.includes(r.id) } : r))
      // Per location, and only then bounded — the fix for a bound that
      // used to be spent campaign-wide before this filter ran.
      const fleeing = flights
        .filter((f) => f.fromLocationId === location.id && (!known || (f._max.turnNumber ?? 0) <= (belief?.asOfTurn ?? -1)))
        .slice(0, FLIGHT_DESTINATIONS_PER_LOCATION)
      return {
        ...entry,
        connections: locationConnectionsFor(location.id, mine, fleeing, locationNameById, shortageAt(location, mine)),
      }
    }

    return entry
  })
}

/**
 * Puts each NPC's portrait on their entry. Runs after fog of war, and matches
 * by name because WikiEntry has no foreign key to the NPC.
 */
async function attachPortraits<T extends { entryType: string; name: string; imageUrl: string | null }>(
  campaignId: string,
  role: UserRole,
  entries: T[]
) {
  if (!entries.some((e) => e.entryType === 'NPC')) return entries
  const npcs = await prisma.nPC.findMany({
    where: { campaignId, ...visibleTo('npc', role) },
    select: { id: true, name: true, portraitUrl: true, portraitStatus: true, portraitRequestedAt: true },
  })
  const byName = new Map(npcs.map((n) => [n.name.toLowerCase(), n]))
  return entries.map((entry) => {
    const npc = entry.entryType === 'NPC' ? byName.get(entry.name.toLowerCase()) : undefined
    return npc ? { ...entry, portrait: { npcId: npc.id, ...portraitState(npc) } } : entry
  })
}

// GET /api/campaigns/[id]/wiki - Get wiki entries
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    // Called-out fix, not a silent behavior change: see quests/route.ts's
    // comment — hand-rolled token parsing here bypassed session revocation.
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id
    const { searchParams } = new URL(request.url)
    const entryType = searchParams.get('type')

    // Verify user is a member of the campaign
    const membership = await getCampaignMembership(user.userId, campaignId)

    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 })
    }

    const whereClause: any = { campaignId }
    if (entryType) {
      whereClause.entryType = entryType
    }

    const entries = await prisma.wikiEntry.findMany({
      where: whereClause,
      orderBy: [
        { importance: 'desc' },
        { name: 'asc' }
      ]
    })

    // Fog of war: WikiEntry rows are matched to their source NPC/Faction/
    // Location by name, not a real FK, so isDiscovered can't be enforced by
    // the query above — cross-reference here instead. This is defense in
    // depth on top of the write-side gating (sceneResolver.ts, wikiSync.ts)
    // for the case where an entity was discovered, got a wiki entry, and
    // was then manually re-hidden via the admin panel. Admins see everything.
    const isAdmin = membership.role === UserRole.ADMIN
    const known = await placesKnownTo(campaignId, { userId: user.userId, role: membership.role })
    const visibleEntries = isAdmin ? entries : await filterDiscoveredEntries(campaignId, entries, known)

    // Entities the fiction knows about but the wiki hasn't written up yet
    // still deserve a row — see visibleEntityStubs above.
    const stubs = await visibleEntityStubs(campaignId, isAdmin, known, entryType, visibleEntries)

    // Attach the requesting user's own per-character NPC standing — must
    // run after fog-of-war filtering above, so an undiscovered NPC's name
    // never gets a chance to match an entry the user shouldn't see exists.
    const combined = await attachMyNpcStanding(campaignId, user.userId, [...visibleEntries, ...stubs])

    // Live simulation numbers for the /world browser's cards. Runs last,
    // for the same reason the standing enrichment runs after filtering: it
    // only ever decorates rows that already survived fog of war.
    const withStats = await attachEntityStats(campaignId, isAdmin, known, combined)

    // #521: the relational half of the same idea. Runs after stats for the
    // same reason stats runs after filtering — it only ever decorates rows
    // that already survived fog of war.
    const withConnections = await attachEntityConnections(campaignId, isAdmin, known, withStats)

    const withPortraits = await attachPortraits(campaignId, membership.role, withConnections)

    // canPaint: only an admin may ask for an NPC's portrait.
    return NextResponse.json({ entries: withPortraits, canPaint: isAdmin })
  } catch (error) {
    console.error('Error fetching wiki entries:', error)
    return NextResponse.json({ error: 'Failed to fetch wiki entries' }, { status: 500 })
  }
}

// POST /api/campaigns/[id]/wiki - Create a wiki entry
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    // Called-out fix, not a silent behavior change: see quests/route.ts's
    // comment — hand-rolled token parsing here bypassed session revocation.
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id

    // Verify user is admin of the campaign (only admins/AI can create entries)
    const membership = await prisma.campaignMembership.findFirst({
      where: {
        campaignId,
        userId: user.userId,
        role: 'ADMIN'
      }
    })

    if (!membership) {
      return NextResponse.json({ error: 'Only campaign admins can create wiki entries' }, { status: 403 })
    }

    const body = await request.json()
    const {
      entryType,
      name,
      summary,
      description,
      tags,
      aliases,
      imageUrl,
      importance,
      lastSeenTurn
    } = body

    const entry = await prisma.wikiEntry.create({
      data: {
        campaignId,
        entryType,
        name,
        summary,
        description,
        tags: tags || [],
        aliases: aliases || [],
        imageUrl,
        importance: importance || 'normal',
        lastSeenTurn,
        createdBy: 'ai'
      }
    })

    return NextResponse.json({ entry }, { status: 201 })
  } catch (error) {
    console.error('Error creating wiki entry:', error)
    return NextResponse.json({ error: 'Failed to create wiki entry' }, { status: 500 })
  }
}
