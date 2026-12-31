// Promises other people make to a player character, and what comes of them.
//
// The other half of pledges.ts. Whoever made it has a will of their own:
// when the time comes, what they think of the character and what sort of
// person they are decides whether they mean to keep it (tick/pledgeTick.ts
// calls `whenDue`). If they do, the storyteller is told to show it. If not,
// it is broken there and then. They owe the character for it, which is a
// real debt the player can call in, and word of it travels like any news.

import type { NpcPledge, Prisma } from '@prisma/client'
import { formatInGameDate, type GeneratedCalendar } from './calendar'
import { EVENT_TEXT, OVERDUE_GRACE_SCENES, findPledge, WEIGHTS, type PledgeChange, type PledgeForSheet } from './pledges'
import { regard, regardMap } from './regard'
import { NEUTRAL_DISPOSITION, parseDisposition } from './tick/npcDispositionTick'
import type { TickContext, WorldChange } from './tick/types'

type Db = Prisma.TransactionClient
const MAX_TEXT = 300
const MOST_IN_PROMPT = 8

/** Pure. Whether somebody means to keep a promise now that it has come due. */
export function meansTo(goodwill: number, weight: number, loyalty: number): boolean {
  return goodwill / 2 + (weight - 2) * 20 + (loyalty - 50) / 2 > -15
}

type Promised = Pick<NpcPledge, 'id' | 'npcId' | 'characterId' | 'description' | 'weight'>
interface People { campaignId: string; npc: { id: string; name: string; locationId: string | null }; character: { id: string; name: string } }

const about = ({ campaignId, npc, character }: People, field: string, p: Promised, newValue: string, reason: string, over: Partial<WorldChange>): WorldChange => ({
  entityType: 'NPC', entityId: npc.id, entityName: npc.name, campaignId, field,
  previousValue: p.description.slice(0, EVENT_TEXT), newValue, reason, significant: true, importance: 'NORMAL',
  originLocationId: npc.locationId, relatedIds: [character.id], ...over,
})

/** End one. A broken word leaves them owing the character. */
async function settle(db: Db, who: People, p: Promised, status: 'KEPT' | 'BROKEN' | 'RELEASED' | 'FAILED', scene: number, outcome: string | null, sceneId?: string): Promise<WorldChange[]> {
  await db.npcPledge.update({
    where: { id: p.id }, data: { status, outcome, turnSettled: scene, sceneSettledId: sceneId ?? null, dueSince: null, ...(sceneId ? { toldAt: new Date() } : {}) },
  })
  if (status === 'RELEASED' || status === 'FAILED') return []
  if (status === 'BROKEN' && p.weight >= 2) {
    await db.debt.create({
      data: {
        campaignId: who.campaignId, characterId: who.character.id, direction: 'OWED_TO_CHARACTER', counterpartyType: 'npc', counterpartyId: who.npc.id, counterpartyName: who.npc.name,
        description: `broke their word to ${who.character.name}: ${p.description}`.slice(0, MAX_TEXT), turnCreated: scene,
      },
    })
  }
  const kept = status === 'KEPT'
  return [about(who, kept ? 'promiseKept' : 'promiseBroken', p, who.character.name,
    `${who.npc.name} ${kept ? 'kept' : 'broke'} their word to ${who.character.name}: ${p.description}${outcome ? ` (${outcome})` : ''}`,
    { significant: !kept, importance: p.weight >= 3 && !kept ? 'MAJOR' : 'NORMAL', causes: [{ type: 'npc.promiseMade', target: [who.npc.id], newValue: [p.description.slice(0, EVENT_TEXT)] }] })]
}

/** What a scene reported about promises made to one character. */
export async function applyNpcPledges(
  db: Db,
  who: { campaignId: string; character: { id: string; name: string }; sceneId?: string },
  reported: PledgeChange[],
  scene: number
): Promise<WorldChange[]> {
  const changes: WorldChange[] = []
  if (reported.length === 0) return changes
  const now = (await db.worldMeta.findUnique({ where: { campaignId: who.campaignId }, select: { totalElapsedGameHours: true } }))?.totalElapsedGameHours ?? 0
  const due = (days: number | undefined) => (days !== undefined && days >= 0 ? now + days * 24 : null)

  for (const change of reported) {
    const description = change.description.trim().slice(0, MAX_TEXT)
    const npc = await db.nPC.findFirst({
      where: { campaignId: who.campaignId, name: { equals: change.by!.trim(), mode: 'insensitive' } }, select: { id: true, name: true, locationId: true, isAlive: true },
    })
    if (!npc || !description) {
      console.warn(`  ⚠️ Nobody called "${change.by}" to hold to "${description}"`)
      continue
    }
    const people: People = { campaignId: who.campaignId, npc, character: who.character }
    const open = (await db.npcPledge.findMany({ where: { characterId: who.character.id, status: 'OPEN', npcId: npc.id }, orderBy: { createdAt: 'asc' } }))
      .map((p) => ({ ...p, toName: npc.name }))

    if (change.action === 'make') {
      if (!npc.isAlive || open.some((p) => p.description.toLowerCase() === description.toLowerCase())) continue
      const made = await db.npcPledge.create({
        data: {
          campaignId: who.campaignId, npcId: npc.id, characterId: who.character.id, description, weight: WEIGHTS[change.weight ?? 'given'],
          dueAtHours: due(change.due_in_days), turnMade: scene, sceneMadeId: who.sceneId ?? null,
        },
      })
      changes.push(about(people, 'promiseMade', made, who.character.name, `${npc.name} gave ${who.character.name} their word: ${description}`, { significant: false, origin: 'sceneResolution' }))
      continue
    }
    const pledge = findPledge(open, description, npc.name)
    if (!pledge) {
      console.warn(`  ⚠️ ${npc.name}: no open promise to ${who.character.name} matches "${description}"`)
      continue
    }
    if (change.action === 'extend') {
      await db.npcPledge.update({ where: { id: pledge.id }, data: { dueAtHours: due(change.due_in_days), dueSince: null } })
      continue
    }
    const status = ({ keep: 'KEPT', break: 'BROKEN', release: 'RELEASED', fail: change.at_fault ? 'BROKEN' : 'FAILED' } as const)[change.action]
    const ended = await settle(db, people, pledge, status, scene, change.outcome?.trim().slice(0, MAX_TEXT) || null, who.sceneId)
    changes.push(...ended.map((c) => ({ ...c, origin: 'sceneResolution' as const })))
  }
  return changes
}

/** The time has come for some of them. `heardOf`: whether the character knows this person is dead. */
export async function whenDue(ctx: TickContext, scene: number, nowHours: number, heardOf: (deadId: string, listenerId: string) => unknown): Promise<WorldChange[]> {
  const changes: WorldChange[] = []
  const due = await ctx.db.npcPledge.findMany({
    where: { campaignId: ctx.campaignId, status: 'OPEN', character: { isAlive: true }, OR: [{ dueAtHours: { lte: nowHours } }, { npc: { isAlive: false } }] },
    include: { npc: { select: { id: true, name: true, locationId: true, isAlive: true, disposition: true } }, character: { select: { id: true, name: true, relationships: true } } },
    orderBy: { id: 'asc' },
  })
  if (ctx.dryRun) return changes
  for (const p of due) {
    const who: People = { campaignId: ctx.campaignId, npc: p.npc, character: p.character }
    if (!p.npc.isAlive) {
      if (heardOf(p.npc.id, p.character.id)) await settle(ctx.db, who, p, 'FAILED', scene, `${p.npc.name} is dead.`)
      continue
    }
    if (p.dueSince === null) {
      const goodwill = regard(regardMap(p.character.relationships)[p.npc.id])
      if (meansTo(goodwill, p.weight, (parseDisposition(p.npc.disposition) ?? NEUTRAL_DISPOSITION).loyalty)) {
        await ctx.db.npcPledge.update({ where: { id: p.id }, data: { dueSince: scene } })
      } else changes.push(...(await settle(ctx.db, who, p, 'BROKEN', scene, 'The time came and went.')))
      continue
    }
    // They meant to, and nobody has said otherwise.
    if (scene >= p.dueSince + OVERDUE_GRACE_SCENES) changes.push(...(await settle(ctx.db, who, p, 'KEPT', scene, null)))
  }
  return changes
}

export const NPC_PLEDGE_SELECT = {
  id: true, characterId: true, description: true, weight: true, status: true, outcome: true, dueAtHours: true, dueSince: true,
  turnSettled: true, sceneMadeId: true, sceneSettledId: true, npc: { select: { name: true, isAlive: true } },
} as const
type Row = Prisma.NpcPledgeGetPayload<{ select: typeof NPC_PLEDGE_SELECT }>

/** One line each for the storyteller: what others have promised a character. */
export function promisedForPrompt(rows: Row[] | undefined, nowHours: number, scene: number): string[] {
  const STILL_SORE = 5
  return (rows ?? [])
    .filter((p) => p.status === 'OPEN' || (p.status === 'BROKEN' && scene - (p.turnSettled ?? 0) <= STILL_SORE))
    .sort((a, b) => (a.dueAtHours ?? Infinity) - (b.dueAtHours ?? Infinity))
    .slice(0, MOST_IN_PROMPT)
    .map((p) => {
      const days = p.dueAtHours === null ? null : Math.round((p.dueAtHours - nowHours) / 24)
      const when = p.status === 'BROKEN' ? `BROKEN: ${p.outcome ?? 'they did not do it'}`
        : !p.npc.isAlive ? 'CANNOT BE KEPT: they are dead, and the character has not heard'
        : p.dueSince !== null ? 'DUE NOW, and they mean to keep it'
        : days === null ? null : days <= 0 ? 'due today' : `due in ${days} day${days === 1 ? '' : 's'}`
      return `"${p.description}" (by ${[p.npc.name, ...(p.weight >= 3 ? ['sworn'] : []), ...(when ? [when] : [])].join(', ')})`
    })
}

export const promisedForSheet = (rows: Row[], nowHours: number, calendar: GeneratedCalendar | null): PledgeForSheet[] => rows.map((p) => ({
  id: p.id, from: p.npc.name, to: null, text: p.description, sworn: p.weight >= 3,
  due: p.dueAtHours === null ? null : formatInGameDate(p.dueAtHours, calendar).display,
  overdue: p.status === 'OPEN' && p.dueAtHours !== null && p.dueAtHours <= nowHours,
  settled: p.status === 'OPEN' ? null : (p.status.toLowerCase() as PledgeForSheet['settled']),
  outcome: p.outcome, news: [], madeInScene: p.sceneMadeId, endedInScene: p.sceneSettledId, endingEvent: null,
}))
