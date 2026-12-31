// How a secret stops being one.
//
// Everybody who knows is a way for it to get out, unless they are putting it
// to better use (leverageTick.ts). Somebody loyal may confide
// in a friend. A rival, or somebody who has come to hate the person it is
// about, lets it out on purpose unless they are too afraid to. And once
// enough people know, it is only a matter of time.
//
// After it is out it travels as news. Whoever the news has reached
// (EventWitness) now knows what it was, and somebody who thought well of a
// player character minds having been kept in the dark.

import type { Prisma } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange, stableHash } from './types'
import { exposeSecret, tell } from '../secrets'
import { feel, regard, regardMap, STRONG_FEELING, TOO_AFRAID_TO_TALK, type RegardMap } from '../regard'
import type { CauseRef } from './causes'

const CONFIDE_PCT = 3
const SPITE_PCT = 8
/** Past this many, it comes out by itself sooner or later. */
const TOO_MANY = 5
const TOO_MANY_PCT = 12
/** Turns after coming out that word of it is still followed. */
const STILL_SPREADING = 40
/** Turns somebody keeps quiet after an answer, whichever it was. */
const BOUGHT_SILENCE = 20

type Temper = 'loyal' | 'indifferent' | 'hostile'

/** Pure: what one person does with it this turn. The roll is 0 to 99. */
export function whatTheyDo(temper: Temper, weight: number, roll: number): 'keep' | 'confide' | 'expose' {
  if (temper === 'hostile') return roll < SPITE_PCT ? 'expose' : 'keep'
  // The worse it is, the less it is said aloud, and least of all by a friend.
  const pct = (CONFIDE_PCT / weight) * (temper === 'loyal' ? 0.5 : 1)
  return roll < pct ? 'confide' : 'keep'
}

export async function tickSecrets(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber } = ctx
  const changes: WorldChange[] = await wordArrives(ctx)

  const secrets = await db.secret.findMany({
    where: { campaignId, exposedTurn: null, turnCreated: { lt: turnNumber }, knowers: { some: { suspects: false, npc: { isAlive: true } } } },
    include: {
      knowers: { where: { suspects: false } },
      character: { select: { relationships: true } },
      npc: { select: { factionId: true } },
      leverage: { where: { holderNpcId: { not: null } }, select: { holderNpcId: true, status: true, turnSettled: true } },
    },
    orderBy: { id: 'asc' },
  })
  if (secrets.length === 0) return { changes }

  // roster-exempt: a secret is kept or not by whoever holds it, however minor.
  const npcs = await db.nPC.findMany({
    where: { campaignId, isAlive: true },
    select: { id: true, name: true, factionId: true, locationId: true },
    orderBy: { id: 'asc' },
  })
  const ties = await db.npcTie.findMany({ where: { campaignId }, select: { npcAId: true, npcBId: true, type: true } })
  const byId = new Map(npcs.map((n) => [n.id, n]))
  const tie = new Map(ties.flatMap((t) => [[`${t.npcAId} ${t.npcBId}`, t.type], [`${t.npcBId} ${t.npcAId}`, t.type]] as const))

  for (const secret of secrets) {
    const knows = new Set(secret.knowers.map((k) => k.npcId))
    const feelings = regardMap(secret.character?.relationships)
    const roll = (who: string, what: string) => stableHash(`${turnNumber}:${secret.id}:${who}:${what}`) % 100

    const out = async (how: string, causes: CauseRef[]) => {
      const exposed = await exposeSecret(db, secret, turnNumber, how, ctx.dryRun)
      changes.push(...exposed.map((c) => (c.field === 'secretExposed' ? { ...c, causes } : c)))
    }
    // Whoever last passed it on, wherever it surfaces.
    const passedOn: CauseRef = { type: 'npc.secretShared', involves: [secret.id] }

    if (secret.knowers.length > TOO_MANY && roll('everybody', 'out') < TOO_MANY_PCT) {
      await out('Too many people knew.', [passedOn])
      continue
    }

    for (const { npcId } of secret.knowers) {
      const npc = npcId ? byId.get(npcId) : undefined
      if (!npc) continue
      // Worth more to them kept, while they are waiting on it or were paid.
      if (secret.leverage.some((l) => l.holderNpcId === npc.id && (l.turnSettled === null || turnNumber - l.turnSettled < BOUGHT_SILENCE))) continue
      const feeling = feelings[npc.id]
      if (secret.characterId && regard(feeling) >= STRONG_FEELING) continue
      const theirs = secret.npcId === npc.id
      const between = secret.npcId ? tie.get(`${npc.id} ${secret.npcId}`) : undefined
      const sameSide = npc.factionId !== null && npc.factionId === (secret.factionId ?? secret.npc?.factionId)
      const temper: Temper = theirs || between === 'ALLY' || sameSide
        ? 'loyal'
        : between === 'RIVAL' || (regard(feeling) <= -STRONG_FEELING && (feeling?.fear ?? 0) < TOO_AFRAID_TO_TALK)
          ? 'hostile'
          : 'indifferent'
      const doing = whatTheyDo(temper, secret.weight, roll(npc.id, 'talk'))
      if (doing === 'keep') continue
      if (doing === 'expose') {
        await out(`${npc.name} let it out.`, [passedOn])
        break
      }

      const friends = npcs.filter((n) => !knows.has(n.id) && n.id !== secret.npcId && tie.get(`${npc.id} ${n.id}`) !== 'RIVAL' && (
        tie.get(`${npc.id} ${n.id}`) === 'ALLY' || (n.factionId !== null && n.factionId === npc.factionId) || (n.locationId !== null && n.locationId === npc.locationId)
      ))
      if (friends.length === 0) continue
      const friend = friends[stableHash(`${turnNumber}:${secret.id}:${npc.id}:friend`) % friends.length]
      if (!ctx.dryRun) await tell(db, secret.id, { npcId: friend.id }, turnNumber, { how: `${npc.name} told them.` })
      changes.push({
        entityType: 'NPC', entityId: npc.id, entityName: npc.name, campaignId,
        field: 'secretShared', previousValue: '(kept)', newValue: friend.name,
        reason: `${npc.name} told ${friend.name} something they were keeping.`,
        significant: false, importance: 'MINOR', originLocationId: npc.locationId, relatedIds: [secret.id, friend.id],
      })
      break
    }
  }
  return { changes }
}

/** Whoever the news has reached now knows what it was about. */
async function wordArrives(ctx: TickContext): Promise<WorldChange[]> {
  const { db, campaignId, turnNumber } = ctx
  if (ctx.dryRun) return []
  const secrets = await db.secret.findMany({
    where: { campaignId, exposedTurn: { gte: turnNumber - STILL_SPREADING } },
    include: { knowers: true, character: { select: { id: true, relationships: true } } },
    orderBy: { id: 'asc' },
  })
  if (secrets.length === 0) return []
  const events = await db.worldEvent.findMany({
    where: {
      campaignId,
      type: { in: ['npc.secretExposed', 'character.secretExposed', 'faction.secretExposed'] },
      newValue: { in: secrets.map((s) => s.id) },
    },
    select: { newValue: true, witnesses: { select: { characterId: true, npcId: true } } },
  })
  const reached = new Map(events.map((e) => [e.newValue, e.witnesses]))
  const feelings = new Map<string, RegardMap>()

  for (const secret of secrets) {
    const knew = new Set(secret.knowers.filter((k) => !k.suspects).map((k) => k.npcId ?? k.characterId))
    for (const { characterId, npcId } of reached.get(secret.id) ?? []) {
      const id = npcId ?? characterId
      if (!id || knew.has(id)) continue
      knew.add(id)
      await tell(db, secret.id, npcId ? { npcId } : { characterId: characterId! }, turnNumber, { how: 'It came out.', subjectAware: true })
      if (!npcId || !secret.character) continue
      const map = feelings.get(secret.character.id) ?? { ...regardMap(secret.character.relationships) }
      if (regard(map[npcId]) <= 0) continue
      map[npcId] = feel(
        map[npcId],
        { trust: -6 * secret.weight, respect: -3 * secret.weight, tension: 4 * secret.weight },
        `kept something from them: ${secret.content}`
      )
      feelings.set(secret.character.id, map)
    }
  }
  for (const [id, relationships] of feelings) {
    await db.character.update({ where: { id }, data: { relationships: relationships as unknown as Prisma.InputJsonObject } })
  }
  return []
}
