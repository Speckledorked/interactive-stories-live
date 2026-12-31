// Promises a player character has made: to whom, by when, and what it is
// worth to them that it is kept.
//
// They used to be lines of text among a character's consequences, which the
// storyteller could bring up or forget. A pledge has somebody on the other
// end of it. Keeping it earns their trust, and breaking it costs exactly
// that. Nothing here spreads the news: a strong enough feeling is carried
// to that person's faction by tickTestimony, and the event itself travels
// as gossip like any other, so breaking your word to a nobody can still
// reach somebody who matters.
//
// Time: `dueAtHours` is on the world clock, which runs while nobody plays.
// So passing it only makes a pledge overdue. It breaks by itself once a few
// scenes have gone by without the character dealing with it, never because
// somebody was away (tick/pledgeTick.ts).
//
// Knowledge: when somebody a pledge depends on dies, it fails only once the
// character hears of it, so the sheet never gives a death away. Whoever it
// was made to reacts when the news reaches them in turn.

import type { Pledge, PledgeStatus, Prisma } from '@prisma/client'
import { formatInGameDate, type GeneratedCalendar } from './calendar'
import { feel, importanceForRegard, type RegardMap } from './regard'
import { STANDING_MAX, STANDING_MIN } from './standing'
import type { PledgeNews } from './pledgeNews'
import type { WorldChange } from './tick/types'

type Db = Prisma.TransactionClient

/** Scenes an overdue pledge waits before it counts as broken. */
export const OVERDUE_GRACE_SCENES = 3
const MAX_IN_PROMPT = 10
const MAX_TEXT = 300
/** How much of a promise's wording its events carry. */
export const EVENT_TEXT = 120

export type PledgeWeight = 'casual' | 'given' | 'sworn'
export const WEIGHTS: Record<PledgeWeight, number> = { casual: 1, given: 2, sworn: 3 }

export interface PledgeChange {
  action: 'make' | 'keep' | 'break' | 'release' | 'extend' | 'fail'
  /** Who made it, when it was made to this character (npcPledges.ts). */
  by?: string
  /** Who it was made to. Nobody, for a vow to oneself or a god. */
  to?: string
  description: string
  weight?: PledgeWeight
  due_in_days?: number
  /** make: who has to stay alive for it to be possible. */
  needs_alive?: string
  /** make: people, places, factions and quests it turns on. */
  about?: string[]
  /** keep/break/release/fail: how it came about. */
  outcome?: string
  /** fail: it was the character's own doing. */
  at_fault?: boolean
  /** fail: whoever it was made to knows already. */
  they_know?: boolean
}

const SETTLED_AS = { keep: 'KEPT', break: 'BROKEN', release: 'RELEASED' } as const satisfies Record<string, PledgeStatus>

/**
 * Pure: what the person on the other end makes of it. A broken word weighs
 * more than a kept one, and an oath more than something said in passing.
 * One that could not be kept is still a disappointment, and as bad as broken
 * when that was the character's doing.
 */
export function feelingAbout(weight: number, status: PledgeStatus, atFault = false): { trust: number; respect: number; tension: number } | null {
  const scale = weight >= 3 ? 1.6 : weight <= 1 ? 0.5 : 1
  const by = (n: number) => Math.round(n * scale)
  if (status === 'BROKEN' || (status === 'FAILED' && atFault)) return { trust: by(-22), respect: by(-12), tension: by(18) }
  if (status === 'KEPT') return { trust: by(14), respect: by(10), tension: by(-6) }
  if (status === 'FAILED') return { trust: by(-4), respect: 0, tension: by(6) }
  return null
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']{3,}/gu) ?? [])

/**
 * Pure: which open pledge a report is about. Descriptions come back
 * reworded, so this takes the exact text, then one containing the other,
 * then the only pledge to that person, then the one sharing the most words.
 */
export function findPledge<T extends Pick<Pledge, 'description' | 'toName'>>(
  open: T[],
  description: string,
  to?: string
): T | null {
  const needle = description.trim().toLowerCase()
  const name = to?.trim().toLowerCase()
  const theirs = name ? open.filter((p) => p.toName?.toLowerCase() === name) : []
  const pool = theirs.length > 0 ? theirs : open

  const exact = pool.find((p) => p.description.toLowerCase() === needle)
  if (exact) return exact
  const within = needle
    ? pool.filter((p) => p.description.toLowerCase().includes(needle) || needle.includes(p.description.toLowerCase()))
    : []
  if (within.length > 0) return within.reduce((a, b) => (b.description.length < a.description.length ? b : a))
  if (theirs.length === 1) return theirs[0]

  const said = words(needle)
  let best: { pledge: T; share: number } | null = null
  for (const pledge of pool) {
    const own = words(pledge.description)
    const shared = [...own].filter((w) => said.has(w)).length
    const share = shared / Math.max(1, Math.min(own.size, said.size))
    if (shared >= 2 && share >= 0.5 && (!best || share > best.share)) best = { pledge, share }
  }
  return best?.pledge ?? null
}

interface Settling {
  campaignId: string
  characterId: string
  characterName: string
  locationId?: string | null
  /** The character's feelings map, changed in place. */
  relationships: RegardMap
  origin?: WorldChange['origin']
  /** The scene this is happening in, if one is. */
  sceneId?: string
}

type Settled = Pick<Pledge, 'id' | 'description' | 'weight' | 'toName' | 'toNpcId' | 'toFactionId'>

/** Whose memory it is held in. A faction's is whoever leads it. */
export async function pledgeHolder(db: Pick<Db, 'nPC'>, pledge: Pick<Pledge, 'toNpcId' | 'toFactionId'>) {
  const select = { id: true, name: true, importance: true } as const
  if (pledge.toNpcId) return db.nPC.findFirst({ where: { id: pledge.toNpcId, isAlive: true }, select })
  if (!pledge.toFactionId) return null
  return db.nPC.findFirst({ where: { factionId: pledge.toFactionId, factionRole: 'LEADER', isAlive: true }, select })
}

/** Land what the end of a pledge does to whoever it was made to. */
export async function reactToPledge(
  db: Db,
  who: Settling,
  pledge: Settled,
  status: PledgeStatus,
  atFault: boolean,
  dryRun = false
): Promise<void> {
  const feeling = feelingAbout(pledge.weight, status, atFault)
  if (!feeling) return
  const holder = await pledgeHolder(db, pledge)
  if (holder) {
    const next = feel(who.relationships[holder.id], feeling, whatTheyDid(status, atFault, pledge.description))
    who.relationships[holder.id] = next
    const importance = importanceForRegard(next)
    if (importance > holder.importance && !dryRun) {
      await db.nPC.update({ where: { id: holder.id }, data: { importance } })
    }
  }

  // Something said in passing is between two people. More than that, given
  // to a faction, is a matter of record.
  if (pledge.toFactionId && pledge.weight >= 2 && (status !== 'FAILED' || atFault)) {
    const key = { characterId_factionId: { characterId: who.characterId, factionId: pledge.toFactionId } }
    const before = (await db.factionStanding.findUnique({ where: key }))?.value ?? 0
    const value = Math.max(STANDING_MIN, Math.min(STANDING_MAX, before + (status === 'KEPT' ? 1 : -1)))
    if (value !== before && !dryRun) {
      await db.factionStanding.upsert({
        where: key,
        create: { campaignId: who.campaignId, characterId: who.characterId, factionId: pledge.toFactionId, value },
        update: { value },
      })
    }
  }
}

const whatTheyDid = (status: PledgeStatus, atFault: boolean, description: string) =>
  `${status === 'KEPT' ? 'kept their word' : status === 'BROKEN' ? 'broke their word' : atFault ? 'made their own promise impossible' : 'could not keep their word'}: ${description}`

/**
 * End a pledge and land what it earned or cost. The caller owns the
 * character row, so feelings are changed on the map it passes and saved by
 * it. Returns the world events to record.
 */
export async function settlePledge(
  db: Db,
  who: Settling,
  settling: Settled,
  status: Exclude<PledgeStatus, 'OPEN'>,
  outcome: string | null,
  sceneTurn: number,
  dryRun = false,
  /** FAILED only. */
  failure: { atFault: boolean; toUnaware: boolean; endedByEventId?: string } = { atFault: false, toUnaware: false }
): Promise<WorldChange[]> {
  // Somebody the world had no record of when the promise was made may be in
  // it by now.
  const pledge = settling.toNpcId || settling.toFactionId
    ? settling
    : { ...settling, ...(await whoIs(db, who.campaignId, settling.toName)) }
  const { atFault } = failure
  const toUnaware = failure.toUnaware && (await pledgeHolder(db, pledge)) !== null
  if (!dryRun) {
    await db.pledge.update({
      where: { id: pledge.id },
      data: { status, outcome, turnSettled: sceneTurn, overdueSince: null, atFault, toUnaware, endedByEventId: failure.endedByEventId ?? null, sceneSettledId: who.sceneId ?? null },
    })
  }
  if (status === 'RELEASED') return []
  if (!toUnaware) await reactToPledge(db, who, pledge, status, atFault, dryRun)

  const to = pledge.toNpcId ?? pledge.toFactionId
  return [{
    entityType: 'CHARACTER',
    entityId: who.characterId,
    entityName: who.characterName,
    campaignId: who.campaignId,
    field: status === 'KEPT' ? 'promiseKept' : status === 'BROKEN' ? 'promiseBroken' : 'promiseFailed',
    // The promise itself, so two settled in one turn stay two events.
    previousValue: pledge.description.slice(0, EVENT_TEXT),
    newValue: pledge.toName ?? '(nobody)',
    reason: `${who.characterName} ${whatTheyDid(status, atFault, pledge.description)}${outcome ? ` (${outcome})` : ''}`,
    significant: true,
    importance: pledge.weight >= 3 ? 'MAJOR' : 'NORMAL',
    originLocationId: who.locationId ?? null,
    relatedIds: to ? [to] : [],
    ...(who.origin ? { origin: who.origin } : {}),
  }]
}

/** Everything a scene reported about one character's promises. */
export async function applyPledgeChanges(
  db: Db,
  who: Settling,
  reported: PledgeChange[],
  sceneTurn: number
): Promise<WorldChange[]> {
  if (reported.length === 0) return []
  const changes: WorldChange[] = []
  const meta = await db.worldMeta.findUnique({ where: { campaignId: who.campaignId }, select: { totalElapsedGameHours: true, simulationTurn: true } })
  const now = meta?.totalElapsedGameHours ?? 0
  const simulationTurn = meta?.simulationTurn ?? 0
  const due = (days: number | undefined) => (days !== undefined && days >= 0 ? now + days * 24 : null)

  for (const change of reported) {
    const description = change.description.trim().slice(0, MAX_TEXT)
    const open = await db.pledge.findMany({
      where: { characterId: who.characterId, status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
    })

    if (change.action === 'make') {
      if (!description) continue
      const to = change.to?.trim() || null
      const same = open.find(
        (p) => p.description.toLowerCase() === description.toLowerCase() && (!to || p.toName?.toLowerCase() === to.toLowerCase())
      )
      if (same) continue
      const { toName, toNpcId, toFactionId } = await whoIs(db, who.campaignId, to)
      const needsNpcId = (await whoIs(db, who.campaignId, change.needs_alive?.trim() || null)).toNpcId
      await db.pledge.create({
        data: {
          campaignId: who.campaignId,
          characterId: who.characterId,
          toName,
          toNpcId,
          toFactionId,
          needsNpcId,
          aboutIds: await idsNamed(db, who.campaignId, change.about ?? []),
          sinceTurn: simulationTurn,
          checkedTurn: simulationTurn,
          description,
          weight: WEIGHTS[change.weight ?? 'given'],
          dueAtHours: due(change.due_in_days),
          turnMade: sceneTurn,
          sceneMadeId: who.sceneId ?? null,
        },
      })
      console.log(`  🤝 ${who.characterName} promised ${toName ?? 'nobody in particular'}: ${description}`)
      const target = toNpcId ?? toFactionId
      changes.push({
        entityType: 'CHARACTER', entityId: who.characterId, entityName: who.characterName, campaignId: who.campaignId,
        field: 'promiseMade', previousValue: '(none)', newValue: description.slice(0, EVENT_TEXT),
        reason: `${who.characterName} gave ${toName ?? 'themselves'} their word: ${description}`,
        // Told by the scene it happened in. Kept so a broken word can be
        // traced back to the giving of it.
        significant: false, importance: 'NORMAL', originLocationId: who.locationId ?? null,
        relatedIds: target ? [target] : [],
        ...(who.origin ? { origin: who.origin } : {}),
      })
      continue
    }

    if (change.action === 'fail') {
      changes.push(...(await failInScene(db, who, change, open, description, sceneTurn)))
      continue
    }
    const pledge = findPledge(open, description, change.to)
    if (!pledge) {
      console.warn(`  ⚠️ ${who.characterName}: no open promise matches "${description}", so nothing was settled`)
      continue
    }
    if (change.action === 'extend') {
      await db.pledge.update({ where: { id: pledge.id }, data: { dueAtHours: due(change.due_in_days), overdueSince: null } })
      continue
    }
    changes.push(
      ...(await settlePledge(db, who, pledge, SETTLED_AS[change.action], change.outcome?.trim().slice(0, MAX_TEXT) || null, sceneTurn))
    )
  }
  return changes
}

/** It turned out in a scene that a promise cannot be kept, or whoever it was made to has now been told. */
async function failInScene(
  db: Db,
  who: Settling,
  change: PledgeChange,
  open: Pledge[],
  description: string,
  sceneTurn: number
): Promise<WorldChange[]> {
  const pledge = findPledge(open, description, change.to)
  if (pledge) {
    const needed = pledge.needsNpcId
      ? await db.nPC.findUnique({ where: { id: pledge.needsNpcId }, select: { isAlive: true } })
      : null
    return settlePledge(db, who, pledge, 'FAILED', change.outcome?.trim().slice(0, MAX_TEXT) || null, sceneTurn, false, {
      atFault: change.at_fault ?? false,
      // With a death behind it, they hear as anybody hears of a death.
      toUnaware: !change.they_know && needed?.isAlive === false,
    })
  }
  const untold = change.they_know
    ? findPledge(await db.pledge.findMany({ where: { characterId: who.characterId, status: 'FAILED', toUnaware: true } }), description, change.to)
    : null
  if (!untold) {
    console.warn(`  ⚠️ ${who.characterName}: no promise matches "${description}", so nothing was settled`)
    return []
  }
  await db.pledge.update({ where: { id: untold.id }, data: { toUnaware: false } })
  await reactToPledge(db, who, untold, 'FAILED', change.at_fault ?? untold.atFault)
  return []
}

/** Who a name belongs to: a person first, then a faction. */
async function whoIs(
  db: Pick<Db, 'nPC' | 'faction'>,
  campaignId: string,
  name: string | null
): Promise<Pick<Pledge, 'toName' | 'toNpcId' | 'toFactionId'>> {
  if (!name) return { toName: null, toNpcId: null, toFactionId: null }
  const where = { campaignId, name: { equals: name, mode: 'insensitive' as const } }
  const npc = await db.nPC.findFirst({ where, select: { id: true, name: true } })
  if (npc) return { toName: npc.name, toNpcId: npc.id, toFactionId: null }
  const faction = await db.faction.findFirst({ where, select: { id: true, name: true } })
  return { toName: faction?.name ?? name, toNpcId: null, toFactionId: faction?.id ?? null }
}

/** Whatever in the world goes by one of these names. */
async function idsNamed(db: Pick<Db, 'nPC' | 'faction' | 'location' | 'quest'>, campaignId: string, names: string[]): Promise<string[]> {
  const wanted = names.map((n) => n.trim()).filter(Boolean).slice(0, 8)
  if (wanted.length === 0) return []
  const where = { campaignId, OR: wanted.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })) }
  const select = { id: true } as const
  const rows = [
    ...(await db.nPC.findMany({ where, select })),
    ...(await db.faction.findMany({ where, select })),
    ...(await db.location.findMany({ where, select })),
    ...(await db.quest.findMany({ where, select })),
  ]
  return rows.map((r) => r.id)
}

/** What readers need of a character's pledges, newest first. */
export const PLEDGE_SELECT = {
  id: true, characterId: true, toName: true, toNpcId: true, toFactionId: true, needsNpcId: true, aboutIds: true,
  sinceTurn: true, description: true, weight: true, status: true, outcome: true,
  dueAtHours: true, overdueSince: true, turnSettled: true, toUnaware: true,
  sceneMadeId: true, sceneSettledId: true, endedByEventId: true,
  needsNpc: { select: { name: true, isAlive: true } },
} as const
type PledgeRow = Prisma.PledgeGetPayload<{ select: typeof PLEDGE_SELECT }>

/** One line per open promise for the storyteller, most pressing first, then broken ones. */
export function describePledges(
  pledges: PledgeRow[] | undefined,
  nowHours: number,
  /** What each character has heard since that bears on it (pledgeNews.ts). */
  news: PledgeNews = new Map()
): { open: string[]; broken: string[]; untold: string[] } {
  const rows = pledges ?? []
  const span = (hours: number) => {
    const n = Math.max(1, Math.round(hours >= 24 ? hours / 24 : hours))
    return `${n} ${hours >= 24 ? 'day' : 'hour'}${n === 1 ? '' : 's'}`
  }
  return {
    open: rows
      .filter((p) => p.status === 'OPEN')
      .sort((a, b) => (a.dueAtHours ?? Infinity) - (b.dueAtHours ?? Infinity) || b.weight - a.weight)
      .slice(0, MAX_IN_PROMPT)
      .map((p) => {
        const left = p.dueAtHours === null ? null : p.dueAtHours - nowHours
        const notes = [
          ...(p.toName ? [`to ${p.toName}`] : []),
          ...(p.weight >= 3 ? ['sworn'] : p.weight <= 1 ? ['said in passing'] : []),
          ...(p.needsNpc?.isAlive === false ? [`CANNOT BE KEPT: ${p.needsNpc.name} is dead, and they have not heard`] : []),
          ...(left === null ? [] : [left <= 0 ? `OVERDUE by ${span(-left)}` : `due in ${span(left)}`]),
          ...(news.has(p.id) ? [`HEARD SINCE: ${news.get(p.id)!.map((n) => n.text).join(' ')}`] : []),
        ]
        return `"${p.description}"${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
      }),
    broken: rows
      .filter((p) => p.status === 'BROKEN')
      .sort((a, b) => (b.turnSettled ?? 0) - (a.turnSettled ?? 0))
      .slice(0, 3)
      .map((p) => `"${p.description}"${p.toName ? ` (to ${p.toName})` : ''}`),
    untold: rows
      .filter((p) => p.status === 'FAILED' && p.toUnaware)
      .slice(0, 3)
      .map((p) => `"${p.description}" (to ${p.toName}${p.outcome ? `: ${p.outcome}` : ''})`),
  }
}

export interface PledgeForSheet {
  id: string
  /** Who made it, when it was made to this character and not by them. */
  from?: string
  to: string | null
  text: string
  sworn: boolean
  due: string | null
  overdue: boolean
  /** Null while it still stands. */
  settled: 'kept' | 'broken' | 'released' | 'failed' | null
  outcome: string | null
  /** What they have heard since that bears on it, while it stands. */
  news: Array<{ eventId: string; text: string }>
  /** Where to read the scene it was made in, and the one it ended in. */
  madeInScene: string | null
  endedInScene: string | null
  /** The event to trace for how it ended. */
  endingEvent: string | null
}

/** The event each settled promise ended in, by the wording it was logged under. */
export type PledgeEndings = ReadonlyMap<string, string>

/** The character sheet's view: dates and words, never weights or costs. */
export function pledgesForSheet(pledges: PledgeRow[], nowHours: number, calendar: GeneratedCalendar | null, news: PledgeNews = new Map(), endings: PledgeEndings = new Map()): PledgeForSheet[] {
  return pledges.map((p) => ({
    id: p.id,
    to: p.toName,
    text: p.description,
    sworn: p.weight >= 3,
    due: p.dueAtHours === null ? null : formatInGameDate(p.dueAtHours, calendar).display,
    overdue: p.status === 'OPEN' && p.dueAtHours !== null && p.dueAtHours <= nowHours,
    settled: p.status === 'OPEN' ? null : (p.status.toLowerCase() as PledgeForSheet['settled']),
    outcome: p.outcome,
    news: p.status === 'OPEN' ? (news.get(p.id) ?? []).map(({ eventId, text }) => ({ eventId, text })) : [],
    madeInScene: p.sceneMadeId,
    endedInScene: p.sceneSettledId,
    // Letting one go is no event of its own, but the news behind it is.
    endingEvent: p.status === 'OPEN' ? null : endings.get(p.description.slice(0, EVENT_TEXT)) ?? p.endedByEventId,
  }))
}

