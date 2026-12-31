// src/lib/game/tick/allegianceTick.ts
//
// People change employers, and they talk.
//
//   tickAllegiance: somebody without a side is taken on by whoever holds the
//     place they live. Somebody whose own side is broke, crumbling or has
//     lost their loyalty can be bought by one that is rich.
//   tickTestimony: somebody with a strong feeling about a player character
//     tells the faction they serve. It moves that faction's view of the
//     character by a step, and their leader remembers who said it and why.
//
// Together these let an insult to an aide follow a character into a room
// they have never entered, and let a kindness do the same.
//
// The feelings are read straight off Character.relationships, and who has
// been told is kept on the same entry (see regard.ts), so telling the same
// people the same thing happens once.

// roster-exempt: both halves are driven by who somebody is to a player
// character or a place. Someone outside this tick's roster still holds their
// grudge, and minor people are never on the roster at all.

import { Prisma } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange, band, stableHash } from './types'
import { parseDisposition } from './npcDispositionTick'
import { RegardMap, STRONG_FEELING, TOO_AFRAID_TO_TALK, feel, mainReason, regard, regardMap } from '../regard'
import { STANDING_MAX, STANDING_MIN, hearsayStep } from '../standing'

/** Chance per turn that somebody ready to move finds a taker. */
export const HIRE_PCT = 12
/** Chance per turn that somebody with something to say says it. */
export const TELL_PCT = 35
/** What it costs to take somebody on. */
const HIRE_COST = 2
/** Below this an NPC's loyalty no longer holds them. */
const DISLOYAL = 35
/** Somebody who has just moved stays put this long. */
export const SETTLED_TURNS = 15
/** How far hearing about somebody moves a leader: always short of a strong
 *  feeling of their own, so talk never sets off more talk. */
const HEARSAY_SHIFT = 10

export const ALLEGIANCE_EVENT_TYPE = 'npc.allegiance'

export interface HiringFaction {
  id: string
  name: string
  resources: number
  stability: number
  /** Set when a player runs it. They do their own hiring. */
  leaderCharacterId: string | null
}

/** Pure: who, if anyone, would take this person on right now. */
export function decideEmployer(
  npc: { factionId: string | null; loyalty: number | undefined; homeOwnerId: string | null },
  active: HiringFaction[]
): HiringFaction | null {
  const own = active.find((f) => f.id === npc.factionId)
  const canPay = active.filter((f) => f.id !== own?.id && !f.leaderCharacterId && band(f.resources) !== 'LOW')
  const rich = canPay
    .filter((f) => band(f.resources) === 'HIGH')
    .sort((a, b) => b.resources - a.resources || (a.id < b.id ? -1 : 1))

  if (!own) return canPay.find((f) => f.id === npc.homeOwnerId) ?? rich[0] ?? null

  const restless =
    band(own.resources) === 'LOW' || band(own.stability) === 'LOW' || (npc.loyalty !== undefined && npc.loyalty < DISLOYAL)
  if (!restless) return null
  return rich.find((f) => f.id === npc.homeOwnerId) ?? rich[0] ?? null
}

/** Pure. The turn goes first: at the end, it barely moves the roll from one
 *  turn to the next, and some people would never once be ready. */
export const openToOffers = (npcId: string, turn: number) => stableHash(`${turn}:${npcId}:hire`) % 100 < HIRE_PCT

export async function tickAllegiance(ctx: TickContext): Promise<TickHandlerResult> {
  const [npcs, factions] = await Promise.all([
    ctx.db.nPC.findMany({
      // Importance 1 is scenery: nobody has given the world a reason to care
      // where they work. A strong feeling about a character is one.
      where: {
        campaignId: ctx.campaignId,
        isAlive: true,
        importance: { gte: 2 },
        OR: [{ factionRole: null }, { factionRole: { not: 'LEADER' } }],
      },
      select: {
        id: true, name: true, factionId: true, disposition: true, locationId: true,
        location: { select: { ownerFactionId: true } },
      },
      orderBy: { id: 'asc' },
    }),
    ctx.db.faction.findMany({
      where: { campaignId: ctx.campaignId, isActive: true },
      select: { id: true, name: true, resources: true, stability: true, leaderCharacterId: true },
    }),
  ])
  const willing = npcs.filter((n) => openToOffers(n.id, ctx.turnNumber))
  if (willing.length === 0 || factions.length === 0) return { changes: [] }

  const recentMoves = await ctx.db.worldEvent.findMany({
    where: {
      campaignId: ctx.campaignId,
      type: ALLEGIANCE_EVENT_TYPE,
      targetId: { in: willing.map((n) => n.id) },
      turnNumber: { gt: ctx.turnNumber - SETTLED_TURNS },
    },
    select: { targetId: true },
  })
  const settled = new Set(recentMoves.map((e) => e.targetId))

  const changes: WorldChange[] = []
  const hiredThisTurn = new Set<string>()
  for (const npc of willing) {
    if (settled.has(npc.id)) continue
    const employer = decideEmployer(
      {
        factionId: npc.factionId,
        loyalty: parseDisposition(npc.disposition)?.loyalty,
        homeOwnerId: npc.location?.ownerFactionId ?? null,
      },
      factions
    )
    if (!employer || hiredThisTurn.has(employer.id)) continue
    hiredThisTurn.add(employer.id)

    const former = factions.find((f) => f.id === npc.factionId)
    const before = employer.resources
    employer.resources = before - HIRE_COST
    if (!ctx.dryRun) {
      await ctx.db.nPC.update({ where: { id: npc.id }, data: { factionId: employer.id, factionRole: 'MEMBER' } })
      await ctx.db.faction.update({ where: { id: employer.id }, data: { resources: employer.resources } })
    }
    changes.push(
      {
        entityType: 'NPC', entityId: npc.id, entityName: npc.name, campaignId: ctx.campaignId,
        field: 'allegiance', previousValue: former?.name ?? '(none)', newValue: employer.name,
        reason: former
          ? `${npc.name} has left ${former.name} for ${employer.name}, who made a better offer`
          : `${npc.name} has entered the service of ${employer.name}`,
        significant: true, importance: 'NORMAL', originLocationId: npc.locationId,
        relatedIds: [employer.id, ...(former ? [former.id] : [])],
      },
      {
        entityType: 'FACTION', entityId: employer.id, entityName: employer.name, campaignId: ctx.campaignId,
        field: 'resources', previousValue: before, newValue: employer.resources,
        reason: `${employer.name} paid to take on ${npc.name}`,
        significant: false, importance: 'NORMAL',
        causes: [{ type: 'npc.allegiance', target: [npc.id], within: 0 }],
      }
    )
  }
  return { changes }
}

/**
 * Pure: is this somebody with something to say to the people they serve, and
 * would they say it? Returns which way it cuts, or 0.
 */
export function decideTestimony(entry: RegardMap[string], factionId: string): -1 | 0 | 1 {
  const strength = regard(entry)
  if (Math.abs(strength) < STRONG_FEELING) return 0
  const direction = strength > 0 ? 1 : -1
  if (direction < 0 && entry.fear >= TOO_AFRAID_TO_TALK) return 0
  return entry.told?.includes(testimonyKey(factionId, direction)) ? 0 : direction
}

const testimonyKey = (factionId: string, direction: number) => `${factionId}:${direction > 0 ? 'warm' : 'cold'}`

export async function tickTestimony(ctx: TickContext): Promise<TickHandlerResult> {
  const characters = await ctx.db.character.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true },
    select: { id: true, name: true, relationships: true },
    orderBy: { id: 'asc' },
  })
  const talkers = characters.flatMap((character) =>
    Object.entries(regardMap(character.relationships))
      .filter(([, entry]) => Math.abs(regard(entry)) >= STRONG_FEELING)
      .map(([npcId]) => npcId)
  )
  if (talkers.length === 0) return { changes: [] }

  const npcs = await ctx.db.nPC.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true, id: { in: [...new Set(talkers)] }, faction: { isActive: true, leaderCharacterId: null } },
    select: {
      id: true, name: true, locationId: true,
      faction: {
        select: {
          id: true, name: true,
          members: { where: { factionRole: 'LEADER', isAlive: true }, select: { id: true }, take: 1 },
        },
      },
    },
    orderBy: { id: 'asc' },
  })

  const changes: WorldChange[] = []
  for (const character of characters) {
    const relationships: RegardMap = { ...regardMap(character.relationships) }

    for (const npc of npcs) {
      const entry = relationships[npc.id]
      if (!entry || !npc.faction) continue
      const direction = decideTestimony(entry, npc.faction.id)
      if (direction === 0) continue
      if (stableHash(`${npc.id}:${character.id}:${ctx.turnNumber}:tell`) % 100 >= TELL_PCT) continue

      const why = mainReason(entry)
      relationships[npc.id] = { ...entry, told: [...(entry.told ?? []), testimonyKey(npc.faction.id, direction)] }

      const leaderId = npc.faction.members[0]?.id
      if (leaderId && leaderId !== npc.id) {
        relationships[leaderId] = feel(
          relationships[leaderId],
          { trust: direction * HEARSAY_SHIFT, tension: -direction * HEARSAY_SHIFT },
          `${npc.name} ${direction > 0 ? 'vouched for' : 'spoke against'} them${why ? `: ${why}` : ''}`
        )
      }

      const key = { characterId_factionId: { characterId: character.id, factionId: npc.faction.id } }
      const before = (await ctx.db.factionStanding.findUnique({ where: key }))?.value ?? 0
      const after = Math.max(STANDING_MIN, Math.min(STANDING_MAX, before + hearsayStep(direction, before)))
      if (!ctx.dryRun) {
        if (after !== before) {
          await ctx.db.factionStanding.upsert({
            where: key,
            create: { campaignId: ctx.campaignId, characterId: character.id, factionId: npc.faction.id, value: after },
            update: { value: after },
          })
        }
        await ctx.db.character.update({
          where: { id: character.id },
          data: { relationships: relationships as unknown as Prisma.InputJsonObject },
        })
      }
      changes.push({
        entityType: 'FACTION', entityId: npc.faction.id, entityName: npc.faction.name, campaignId: ctx.campaignId,
        field: 'testimony', previousValue: before, newValue: after,
        reason: `${npc.name} ${direction > 0 ? 'vouched for' : 'spoke against'} ${character.name} to ${npc.faction.name}${why ? `: ${why}` : ''}`,
        significant: true, importance: 'NORMAL', originLocationId: npc.locationId,
        relatedIds: [npc.id],
      })
      // One voice a turn, so a reputation builds instead of landing at once.
      break
    }
  }
  return { changes }
}
