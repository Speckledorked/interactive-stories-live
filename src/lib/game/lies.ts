// Lies: something somebody says that they know is not so.
//
// Rumors were always bent by accident on the way (tick/informationTick.ts).
// A lie is told on purpose, by one NPC, for a reason, and each person who
// hears it either believes it or sees through it. NPCs tell them while nobody
// is playing (tick/lieTick.ts) and to the characters' faces in scenes.
//
// THE BOUNDARY: who is lying goes to the storyteller, and to a player only
// once their own character has seen through it. An event that carries a lie
// says what is being said, and never whether it is so.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { findSecret, sameness, secretRef as ref } from './secrets'
import type { WorldChange } from './tick/types'
import type { SimTurn } from './turnClock'

type Db = Prisma.TransactionClient

export interface LieChange {
  action: 'tell' | 'catch'
  /** The short id from the storyteller's list. */
  id?: string
  /** tell: the NPC who is lying. */
  liar?: string
  /** What they said, or enough of it to tell which lie is meant. */
  claim?: string
  truth?: string
  about?: string
  motive?: string
  /** tell: the id of the secret it covers for. */
  covers?: string
  /** Who heard it, or who has now seen through it. Everybody present if left out. */
  who?: string[]
  how?: string
  /** catch: it was shown up in front of others, not only noticed. */
  public?: boolean
}

const MAX_TEXT = 300
const MAX_IN_PROMPT = 8
/** Turns a lie nobody has questioned stays in play, unless it covers a secret. */
export const LIE_LASTS = 60
/** What being shown up costs a faction whose leader lied about its affairs. */
const INFLUENCE_LOST = 6

const tidy = (text: string | undefined) => text?.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) || null

export type Hearer = { npcId: string } | { characterId: string }

/** They have heard it. Seeing through it is never undone by hearing it again. */
export async function hear(db: Db, lieId: string, hearer: Hearer, turn: number, seen?: { how: string | null }): Promise<void> {
  const already = await db.lieHearer.findFirst({ where: { lieId, ...hearer } })
  if (!already) {
    await db.lieHearer.create({
      data: {
        lieId,
        npcId: 'npcId' in hearer ? hearer.npcId : null,
        characterId: 'characterId' in hearer ? hearer.characterId : null,
        seenThrough: Boolean(seen), how: seen?.how ?? null, turnHeard: turn,
      },
    })
  } else if (seen && !already.seenThrough) {
    await db.lieHearer.update({ where: { id: already.id }, data: { seenThrough: true, how: seen.how } })
  }
}

type Told = Prisma.LieGetPayload<{ include: { liar: { select: { name: true; locationId: true; factionId: true; factionRole: true } } } }>
export const WITH_LIAR = { liar: { select: { name: true, locationId: true, factionId: true, factionRole: true } } } as const

/**
 * Shown up in public. It travels as news, and what the liar loses with each
 * person who believed them follows as the news reaches them (tick/lieTick.ts).
 */
export async function catchLie(db: Db, lie: Told, turn: SimTurn, how: string | null, dryRun = false): Promise<WorldChange[]> {
  const { liar } = lie
  if (!dryRun) await db.lie.update({ where: { id: lie.id }, data: { caughtTurn: turn, caughtHow: how } })
  const subject = lie.npcId ?? lie.characterId ?? lie.factionId
  const changes: WorldChange[] = [{
    entityType: 'NPC', entityId: lie.liarId, entityName: liar.name, campaignId: lie.campaignId,
    field: 'caughtLying', previousValue: 'believed', newValue: lie.id,
    reason: `${liar.name} was caught in a lie: "${lie.claim}"${how ? ` (${how})` : ''}`,
    significant: true, importance: 'NORMAL', originLocationId: liar.locationId,
    relatedIds: subject ? [subject] : [],
    causes: lie.eventId ? [{ eventId: lie.eventId }] : [],
  }]
  const politics = lie.kind === 'FACTION_WEAK' || lie.kind === 'FACTION_STRONG'
  const faction = politics && liar.factionId && liar.factionRole === 'LEADER'
    ? await db.faction.findUnique({ where: { id: liar.factionId }, select: { id: true, name: true, influence: true, isActive: true } })
    : null
  if (faction?.isActive && faction.influence > 0) {
    const influence = Math.max(0, faction.influence - INFLUENCE_LOST)
    if (!dryRun) await db.faction.update({ where: { id: faction.id }, data: { influence } })
    changes.push({
      entityType: 'FACTION', entityId: faction.id, entityName: faction.name, campaignId: lie.campaignId,
      field: 'influence', previousValue: faction.influence, newValue: influence,
      reason: `Nobody takes the word of ${faction.name} after ${liar.name} was caught lying.`,
      significant: true, importance: 'NORMAL', relatedIds: [lie.liarId],
      causes: [{ type: 'npc.caughtLying', target: [lie.liarId], within: 0 }],
    })
  }
  return changes
}

/** Everything a scene reported about who lied and who noticed. */
export async function applyLieChanges(db: Db, campaignId: string, reported: LieChange[], turn: SimTurn, present: string[]): Promise<WorldChange[]> {
  const select = { id: true, name: true } as const
  const npcs = await db.nPC.findMany({ where: { campaignId }, select })
  const characters = await db.character.findMany({ where: { campaignId }, select })
  const factions = await db.faction.findMany({ where: { campaignId }, select })
  const among = (people: Array<{ id: string; name: string }>, name: string | undefined) => {
    const wanted = name?.trim().toLowerCase()
    return wanted ? people.find((p) => p.id === name || p.name.toLowerCase() === wanted) : undefined
  }
  const whoAre = (names: string[] | undefined): Hearer[] => names?.length
    ? names.flatMap((name): Hearer[] => {
        const character = among(characters, name)
        if (character) return [{ characterId: character.id }]
        const npc = among(npcs, name)
        return npc ? [{ npcId: npc.id }] : []
      })
    : present.map((characterId) => ({ characterId }))
  const changes: WorldChange[] = []

  for (const change of reported) {
    const open = await db.lie.findMany({ where: { campaignId, caughtTurn: null }, include: WITH_LIAR, orderBy: { createdAt: 'asc' } })
    const how = tidy(change.how)

    if (change.action === 'tell') {
      const liar = among(npcs, change.liar)
      const [claim, truth] = [tidy(change.claim), tidy(change.truth)]
      if (!liar || !claim || !truth) continue
      const same = findLie(open, change) ?? open.find((l) => l.liarId === liar.id && sameness(l.claim, claim) >= 0.6)
      const character = among(characters, change.about)
      const npc = character ? undefined : among(npcs, change.about)
      const faction = character || npc ? undefined : among(factions, change.about)
      const covers = change.covers
        ? findSecret(await db.secret.findMany({ where: { campaignId, exposedTurn: null }, select: { id: true, content: true } }), { id: change.covers })
        : null
      const lie = same ?? (await db.lie.create({
        data: {
          campaignId, liarId: liar.id, kind: covers ? 'COVER' : 'OTHER',
          npcId: npc?.id ?? null, characterId: character?.id ?? null, factionId: faction?.id ?? null,
          claim, truth, motive: tidy(change.motive), secretId: covers?.id ?? null, turnTold: turn,
        },
      }))
      for (const hearer of whoAre(change.who)) {
        if (!('npcId' in hearer) || hearer.npcId !== liar.id) await hear(db, lie.id, hearer, turn)
      }
      continue
    }

    const lie = findLie(open, change)
    if (!lie) {
      console.warn(`  ⚠️ No lie matches "${change.id ?? change.claim ?? ''}", so nobody caught anything`)
      continue
    }
    for (const hearer of whoAre(change.who)) await hear(db, lie.id, hearer, turn, { how })
    if (change.public) {
      for (const characterId of present) await hear(db, lie.id, { characterId }, turn, { how })
      changes.push(...(await catchLie(db, lie, turn, how)).map((c) => ({ ...c, origin: 'sceneResolution' as const })))
    }
  }
  return changes
}

/** Pure: which lie a report means. By id, else by its wording. */
export function findLie<T extends { id: string; claim: string }>(lies: T[], change: Pick<LieChange, 'id' | 'claim'>): T | null {
  const byId = change.id ? lies.find((l) => l.id === change.id || ref(l.id) === change.id) : undefined
  if (byId || !change.claim) return byId ?? null
  const said = change.claim
  const best = lies.map((l) => ({ l, score: sameness(l.claim, said) })).sort((a, b) => b.score - a.score)[0]
  return best && best.score >= 0.5 ? best.l : null
}

const FULL = {
  liar: { select: { name: true, isDiscovered: true } },
  secret: { select: { id: true } },
  hearers: { orderBy: { id: 'asc' }, include: { npc: { select: { name: true, isAlive: true } }, character: { select: { name: true } } } },
} satisfies Prisma.LieInclude
type FullLie = Prisma.LieGetPayload<{ include: typeof FULL }>

/** Pure: one line of the storyteller's list. */
export function describeLie(lie: FullLie): string {
  const here = lie.hearers.filter((h) => h.character || h.npc?.isAlive)
  const names = (seen: boolean) => here
    .filter((h) => h.seenThrough === seen)
    .map((h) => `${h.character?.name ?? h.npc!.name}${seen && h.how ? ` (${h.how})` : ''}`)
  const [believe, know] = [names(false), names(true)]
  return `[${ref(lie.id)}] ${lie.liar.name} says: "${lie.claim}" The truth: ${lie.truth}${lie.motive ? ` Why: ${lie.motive}` : ''}` +
    `${lie.secret ? ` It covers secret ${ref(lie.secret.id)}.` : ''}` +
    `${believe.length > 0 ? ` Have heard it and do not know better: ${believe.join(', ')}.` : ''}` +
    `${know.length > 0 ? ` Have seen through it: ${know.join('; ')}.` : ''}` +
    `${lie.caughtTurn !== null ? ` THIS LIE IS OUT${lie.caughtHow ? ` (${lie.caughtHow})` : ''}.` : ''}`
}

/** The lies in play among whoever the storyteller is about to write. */
export async function liesForScene(campaignId: string, here: { npcIds: string[]; characterIds: string[] }): Promise<string[]> {
  const meta = await prisma.worldMeta.findUnique({ where: { campaignId }, select: { simulationTurn: true } })
  const since = (meta?.simulationTurn ?? 0) - LIE_LASTS
  const lies = await prisma.lie.findMany({
    where: {
      campaignId,
      liar: { isAlive: true },
      AND: [
        { OR: [{ caughtTurn: { gte: since } }, { caughtTurn: null, OR: [{ turnTold: { gte: since } }, { secret: { exposedTurn: null } }] }] },
        {
          OR: [
            { liarId: { in: here.npcIds } },
            { characterId: { in: here.characterIds } },
            { hearers: { some: { characterId: { in: here.characterIds } } } },
          ],
        },
      ],
    },
    include: FULL,
    orderBy: [{ turnTold: 'desc' }, { id: 'asc' }],
    take: 40,
  })
  return lies
    // Somebody the party has never met stays out of the storyteller's hands.
    .filter((l) => l.liar.isDiscovered)
    .slice(0, MAX_IN_PROMPT)
    .map(describeLie)
}

export interface CaughtLie {
  id: string
  liar: string
  claim: string
  how: string | null
}

/**
 * The lies one character has seen through. Never the truth behind one, which
 * may be a secret they have only half of, and never one they still believe.
 */
export async function liesCaughtBy(characterId: string): Promise<CaughtLie[]> {
  const rows = await prisma.lieHearer.findMany({
    where: { characterId, seenThrough: true },
    select: { how: true, lie: { select: { id: true, claim: true, liar: { select: { name: true } } } } },
    orderBy: [{ lie: { createdAt: 'desc' } }, { id: 'asc' }],
    take: 30,
  })
  return rows.map(({ how, lie }) => ({ id: lie.id, liar: lie.liar.name, claim: lie.claim, how }))
}
