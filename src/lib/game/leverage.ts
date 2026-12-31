// Using a secret instead of spreading it.
//
// Somebody who knows a thing can hold it over whoever it would hurt. Giving
// in costs what was asked, and whoever asked may ask again. Refusing dares
// them to let it out. It works the same from a player to an NPC, from an NPC
// to a player, and between NPCs.
//
// THE BOUNDARY is the one in ./secrets.ts: only the two of them know it
// happened. The event it leaves is never shown (SILENT_TYPES), so what
// follows, such as a leader stepping down, reaches everybody else unexplained.

import type { FactionLawKind, LeverageStatus, LeverageWant, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { seekPeace, warOf } from './command'
import { wantWords } from './leverageTerms'
import { feel, regardMap } from './regard'
import { RULED, RuleError, changeLaw, handOver, npcLeader } from './rule'
import { exposeSecret, findSecret, tell } from './secrets'
import { canonicalPair } from './tieGraph'
import type { CauseRef } from './tick/causes'
import type { WorldChange } from './tick/types'
import type { SimTurn } from './turnClock'

type Db = Prisma.TransactionClient

/** What a leader's stores lose to somebody who has something on them. */
const HUSH_MONEY = 10
/** The most one secret squeezes out of an NPC at once, for a player. */
const MOST_PER_WEIGHT = 100

const PERSON = { select: { id: true, name: true, isAlive: true, factionId: true, factionRole: true, locationId: true, disposition: true, isDiscovered: true } } as const
const PLAYER = { select: { id: true, name: true, isAlive: true, userId: true, relationships: true, resources: true, locationId: true } } as const
export const HELD = {
  secret: { include: { knowers: true } },
  holderNpc: PERSON, targetNpc: PERSON, holderCharacter: PLAYER, targetCharacter: PLAYER,
} satisfies Prisma.LeverageInclude
export type Hold = Prisma.LeverageGetPayload<{ include: typeof HELD }>

export const holderOf = (l: Hold) => (l.holderNpc ?? l.holderCharacter)!
export const targetOf = (l: Hold) => (l.targetNpc ?? l.targetCharacter)!

const settle = (db: Db, l: Hold, status: LeverageStatus, turn: number) => {
  l.status = status
  return db.leverage.update({ where: { id: l.id }, data: { status, turnSettled: turn } })
}

/** Only the two of them know. It is saved so that what follows has a cause. */
function between(l: Hold, how: string, causes: CauseRef[] = []): WorldChange {
  const holder = holderOf(l)
  return {
    entityType: l.holderNpc ? 'NPC' : 'CHARACTER', entityId: holder.id, entityName: holder.name, campaignId: l.campaignId,
    field: 'leverageUsed', previousValue: l.want, newValue: l.status,
    reason: `${holder.name} held something over ${targetOf(l).name}, who ${how}.`,
    significant: false, importance: 'MINOR', originLocationId: holder.locationId, relatedIds: [l.secretId, targetOf(l).id], causes,
  }
}
const because = (l: Hold): CauseRef[] => [{ type: ['npc.leverageUsed', 'character.leverageUsed'], target: [holderOf(l).id], involves: [l.secretId], within: 0 }]

/** Nobody forgives being squeezed. */
async function resents(db: Db, l: Hold, turn: number, inScene: boolean): Promise<void> {
  // What they made of a player to their face is in the scene's own report.
  if (!l.targetNpc || (inScene && l.holderCharacter)) return
  if (l.holderNpc) {
    const pair = canonicalPair(l.holderNpc.id, l.targetNpc.id)
    if (!pair) return
    const ends = { npcAId: pair.aId, npcBId: pair.bId }
    await db.npcTie.upsert({ where: { npcAId_npcBId: ends }, update: { type: 'RIVAL', since: turn }, create: { campaignId: l.campaignId, ...ends, type: 'RIVAL', since: turn } })
    return
  }
  const { relationships } = await db.character.findUniqueOrThrow({ where: { id: l.holderCharacter!.id }, select: { relationships: true } })
  const map = { ...regardMap(relationships) }
  map[l.targetNpc.id] = feel(map[l.targetNpc.id], { trust: -25, tension: 20, fear: 5 * l.secret.weight }, 'threatened to tell what they were hiding')
  await db.character.update({ where: { id: l.holderCharacter!.id }, data: { relationships: map as unknown as Prisma.InputJsonObject } })
}

/**
 * They give in. `inScene`: whatever changed hands in front of everybody,
 * money and confidences included, is reported by the scene as it always is.
 */
export async function giveIn(db: Db, l: Hold, turn: SimTurn, inScene = false): Promise<WorldChange[]> {
  const [holder, target] = [holderOf(l), targetOf(l)]
  await settle(db, l, 'GAVE_IN', turn)
  await resents(db, l, turn, inScene)
  const changes = [between(l, 'gave in')]
  if (!l.targetNpc) return changes

  const causes = because(l)
  const ruled = target.id && l.targetNpc.factionRole === 'LEADER' && l.targetNpc.factionId
    ? await db.faction.findFirst({ where: { id: l.targetNpc.factionId, isActive: true }, include: RULED })
    : null
  // They may have lost the seat since they were asked.
  const f = ruled && npcLeader(ruled)?.id === target.id ? ruled : null
  const ruling = { db, turn, causes }
  try {
    if (l.want === 'LAW' && f && l.law) changes.push(...(await changeLaw(ruling, f, l.law, !l.repeal, true)))
    if (l.want === 'OFFICE' && f) {
      const successor = f.members.find((m) => m.id === l.holderNpc?.id)
      if (successor) changes.push(await handOver(ruling, f, successor, causes))
    }
    if (l.want === 'TRUCE' && f) changes.push(...(await standDown(db, l, f, turn)))
  } catch (error) {
    // Asked for something that turned out not to be theirs to give.
    if (!(error instanceof RuleError)) throw error
  }
  if (inScene) return changes

  if (l.want === 'COIN') {
    if (l.holderCharacter) {
      const { resources } = await db.character.findUniqueOrThrow({ where: { id: holder.id }, select: { resources: true } })
      const purse = { ...((resources as Prisma.JsonObject | null) ?? {}) }
      const paid = Math.min(l.amount ?? 0, MOST_PER_WEIGHT * l.secret.weight)
      purse.gold = (typeof purse.gold === 'number' ? purse.gold : 0) + paid
      await db.character.update({ where: { id: holder.id }, data: { resources: purse as Prisma.InputJsonObject } })
    }
    if (f) {
      const resources = Math.max(0, f.resources - HUSH_MONEY)
      await db.faction.update({ where: { id: f.id }, data: { resources } })
      const theirs = l.holderNpc?.factionRole === 'LEADER' ? l.holderNpc.factionId : null
      if (theirs && theirs !== f.id) {
        const { resources: had } = await db.faction.findUniqueOrThrow({ where: { id: theirs }, select: { resources: true } })
        await db.faction.update({ where: { id: theirs }, data: { resources: Math.min(100, had + HUSH_MONEY) } })
      }
      changes.push({
        entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId: l.campaignId, field: 'resources',
        previousValue: f.resources, newValue: resources, reason: `${target.name} paid ${holder.name} for their silence`,
        significant: false, importance: 'MINOR', relatedIds: [target.id], causes,
      })
    }
  }
  if (l.want === 'SECRET') {
    const known = await db.secret.findFirst({
      where: {
        campaignId: l.campaignId, exposedTurn: null, id: { not: l.secretId }, npcId: { not: holder.id },
        AND: [
          { knowers: { some: { npcId: target.id, suspects: false } } },
          { knowers: { none: { suspects: false, ...(l.holderNpc ? { npcId: holder.id } : { characterId: holder.id }) } } },
        ],
      },
      orderBy: [{ weight: 'asc' }, { id: 'asc' }],
    })
    if (known) await tell(db, known.id, l.holderNpc ? { npcId: holder.id } : { characterId: holder.id }, turn, { how: `${target.name} told them, to keep something else quiet.` })
  }
  return changes
}

/** Peace with whoever is asking, or at least an end to the feud. */
async function standDown(db: Db, l: Hold, f: Prisma.FactionGetPayload<{ include: typeof RULED }>, turn: SimTurn): Promise<WorldChange[]> {
  const other = l.holderNpc?.factionId
    ?? (await db.faction.findFirst({ where: { campaignId: l.campaignId, isActive: true, leaderCharacterId: l.holderCharacter?.id ?? '' }, select: { id: true } }))?.id
  if (!other || other === f.id) return []
  const war = await warOf(db, f.id)
  const mine = war?.participants.find((p) => p.factionId === f.id)
  const theirs = war?.participants.find((p) => p.factionId === other)
  if (war && mine && theirs && mine.side !== theirs.side) {
    // A player's people make peace when the player says so, unless it is
    // the player who is asking for it.
    const foe = [war.attacker, war.defender].find((s) => s.id !== f.id)!
    const agreed = foe.id === other && (!foe.leaderCharacterId || foe.leaderCharacterId === l.holderCharacter?.id)
    return (await seekPeace({ db, turn }, f, agreed)).map((c) => ({ ...c, causes: [...because(l), ...(c.causes ?? [])] }))
  }
  const pair = canonicalPair(f.id, other)!
  const { count } = await db.factionTie.deleteMany({ where: { factionAId: pair.aId, factionBId: pair.bId, type: 'RIVAL' } })
  if (count === 0) return []
  return [{
    entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId: l.campaignId, field: 'relationship',
    previousValue: 'RIVAL', newValue: 'NEUTRAL', reason: `${f.name} has let an old quarrel drop`,
    significant: true, importance: 'NORMAL', relatedIds: [other], causes: because(l),
  }]
}

/** They will not. What the other does about it comes next. */
export async function defy(db: Db, l: Hold, turn: SimTurn, inScene = false): Promise<WorldChange[]> {
  await settle(db, l, 'DEFIED', turn)
  await resents(db, l, turn, inScene)
  return [between(l, 'refused')]
}

/** Refused, and doing as they said they would. */
export async function letItOut(db: Db, l: Hold, turn: SimTurn): Promise<WorldChange[]> {
  await settle(db, l, 'CARRIED_OUT', turn)
  const causes = [{ ...because(l)[0], within: 20 }]
  const out = await exposeSecret(db, l.secret, turn, `${holderOf(l).name} let it out when ${targetOf(l).name} would not give in.`)
  return out.map((c) => (c.field === 'secretExposed' ? { ...c, causes } : c))
}

/** Refused, and thinking better of it. */
export const backDown = (db: Db, l: Hold, turn: SimTurn) => settle(db, l, 'BACKED_DOWN', turn)
export const lapse = (db: Db, l: Hold, turn: SimTurn) => settle(db, l, 'LAPSED', turn)

export interface LeverageChange {
  action: 'press' | 'yield' | 'refuse'
  id?: string
  secret?: string
  /** Who is holding it over somebody. */
  who?: string[]
  /** press: over whom, when that is not whoever it is about. */
  over?: string
  want?: 'coin' | 'law' | 'office' | 'truce' | 'secret' | 'favor'
  terms?: string
  amount?: number
  law?: FactionLawKind
}

/** What a scene reported. After the secrets themselves, so somebody can learn a thing and use it at once. */
export async function applyLeverageChanges(db: Db, campaignId: string, reported: LeverageChange[], turn: SimTurn, present: string[]): Promise<WorldChange[]> {
  const changes: WorldChange[] = []
  if (reported.length === 0) return changes
  const select = { id: true, name: true } as const
  const npcs = await db.nPC.findMany({ where: { campaignId, isAlive: true }, select })
  const characters = await db.character.findMany({ where: { campaignId, isAlive: true }, select })
  const find = (name: string | undefined) => {
    const wanted = name?.trim().toLowerCase()
    if (!wanted) return null
    const character = characters.find((p) => p.name.toLowerCase() === wanted)
    if (character) return { characterId: character.id }
    const npc = npcs.find((p) => p.name.toLowerCase() === wanted)
    return npc ? { npcId: npc.id } : null
  }
  const scene = (await db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } }))?.currentTurnNumber ?? 0

  for (const change of reported) {
    const held = await db.secret.findMany({ where: { campaignId, exposedTurn: null }, include: { knowers: true }, orderBy: { createdAt: 'asc' } })
    const secret = findSecret(held, change)
    const holder = find(change.who?.[0])
    if (!secret) {
      console.warn(`  ⚠️ No secret matches "${change.id ?? change.secret ?? ''}", so nothing was held over anybody`)
      continue
    }
    const mine = { holderNpcId: holder?.npcId ?? null, holderCharacterId: holder?.characterId ?? null }

    if (change.action === 'press') {
      const about = secret.characterId ? { characterId: secret.characterId } : secret.npcId ? { npcId: secret.npcId } : null
      const target = find(change.over) ?? about
      const knows = holder && secret.knowers.some((k) => !k.suspects && (holder.npcId ? k.npcId === holder.npcId : k.characterId === holder.characterId))
      const oneself = holder && target && holder.npcId === target.npcId && holder.characterId === target.characterId
      if (!holder || !target || !knows || oneself) continue
      await tell(db, secret.id, holder, turn, { subjectAware: true })
      const data = {
        want: (change.want ?? 'favor').toUpperCase() as LeverageWant,
        amount: change.amount && change.amount > 0 ? Math.min(MOST_PER_WEIGHT * secret.weight, Math.round(change.amount)) : null,
        terms: change.terms?.replace(/\s+/g, ' ').trim().slice(0, 200) || null,
        law: change.want === 'law' ? change.law ?? null : null,
        repeal: false,
      }
      if (data.law && target.npcId) {
        const standing = await db.factionLaw.count({ where: { kind: data.law, turnRepealed: null, faction: { members: { some: { id: target.npcId, factionRole: 'LEADER' } } } } })
        data.repeal = standing > 0
      }
      const asked = await db.leverage.findFirst({ where: { secretId: secret.id, ...mine, status: { in: ['PRESSED', 'DEFIED'] } } })
      if (asked) {
        // Asked for something else instead.
        await db.leverage.update({ where: { id: asked.id }, data: { ...data, status: 'PRESSED', turnSettled: null } })
        continue
      }
      await db.leverage.create({
        data: {
          campaignId, secretId: secret.id, holderNpcId: mine.holderNpcId, holderCharacterId: mine.holderCharacterId, targetNpcId: target.npcId ?? null, targetCharacterId: target.characterId ?? null,
          ...data, turnPressed: turn, sceneRaised: scene,
          // Whoever was there does not need a letter about it.
          toldAt: !target.characterId || present.includes(target.characterId) ? new Date() : null,
        },
      })
      continue
    }

    const waiting = await db.leverage.findMany({
      where: { secretId: secret.id, status: { in: ['PRESSED', 'DEFIED'] } }, include: HELD, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    })
    // Named by whoever holds it, or, as happens, by whoever is answering.
    const has = (npcId: string | null, characterId: string | null) => holder && npcId === mine.holderNpcId && characterId === mine.holderCharacterId
    const open = waiting.find((l) => has(l.holderNpcId, l.holderCharacterId)) ?? waiting.find((l) => has(l.targetNpcId, l.targetCharacterId)) ?? (waiting.length === 1 ? waiting[0] : undefined)
    if (!open || (change.action === 'refuse' && open.status === 'DEFIED')) continue
    const came = change.action === 'yield' ? await giveIn(db, open, turn, true) : await defy(db, open, turn, true)
    changes.push(...came.map((c) => ({ ...c, origin: 'sceneResolution' as const })))
  }
  return changes
}

export interface HoldForPlayer {
  secretId: string
  /** 'over you' or 'yours'. */
  side: 'against' | 'mine'
  text: string
}

const YOURS: Partial<Record<LeverageStatus, (who: string) => string>> = {
  PRESSED: (who) => `You are waiting for ${who}’s answer.`,
  DEFIED: (who) => `${who} refused. What you do about it is up to you.`,
  GAVE_IN: (who) => `${who} gave in.`,
}

/** What a character is having held over them, and what they hold over others, in words for their player. */
export async function holdsForPlayer(characterId: string): Promise<HoldForPlayer[]> {
  const holds = await prisma.leverage.findMany({
    where: {
      secret: { exposedTurn: null },
      OR: [
        { targetCharacterId: characterId, status: { in: ['PRESSED', 'DEFIED', 'GAVE_IN'] } },
        { holderCharacterId: characterId, status: { in: ['PRESSED', 'DEFIED', 'GAVE_IN'] } },
      ],
    },
    include: HELD, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 20,
  })
  const seen = new Set<string>()
  return holds.flatMap((l): HoldForPlayer[] => {
    const mine = l.holderCharacterId === characterId
    // Only where things stand now, not every time it has come up.
    const key = `${l.secretId} ${holderOf(l).id}`
    if (seen.has(key)) return []
    seen.add(key)
    if (mine) return [{ secretId: l.secretId, side: 'mine', text: `You asked for ${wantWords(l)}. ${YOURS[l.status]!(targetOf(l).name)}` }]
    const who = holderOf(l).name
    return [{
      secretId: l.secretId, side: 'against',
      text: l.status === 'PRESSED' ? `${who} knows, and wants ${wantWords(l)} to keep quiet. Give your answer in a scene.`
        : l.status === 'DEFIED' ? `${who} knows. You refused them, and they have not said what they will do.`
          : `${who} knows. You gave them what they wanted, and they have kept quiet.`,
    }]
  })
}
