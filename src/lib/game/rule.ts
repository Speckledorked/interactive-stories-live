// Running a faction: its laws, and what its own people put to its leader.
//
// The same functions serve a player ruling from the page, a player ruling in
// a scene, and NPC leaders deciding for themselves (tick/politicsTick.ts).
// Every one of a faction's people belongs to a camp (./laws.ts) and has a
// loyalty, the one NPC.disposition always had: it decides who can be hired
// away, who follows a conqueror, and here, who asks, who plots and who stands
// by the leader when it comes to that.

import type { FactionLawKind, FactionMatter, FactionMatterOutcome, Prisma } from '@prisma/client'
import { parseDisposition, NEUTRAL_DISPOSITION } from './tick/npcDispositionTick'
import { clamp, type WorldChange } from './tick/types'
import type { CauseRef } from './tick/causes'
import { feel, regard, regardMap } from './regard'
import {
  ANSWER_MEANS, CAMPS, CHALLENGE_ANSWERS, LAWS, LAW_KINDS, MOST_LAWS, OUTCOMES, PETITION_ANSWERS,
  campOf, describePetition, feelsAbout, moodOf, type Answer, type Camp,
} from './laws'

type Db = Prisma.TransactionClient

/** Turns a law must stand before it can be struck down again. */
export const LAW_SETTLES = 3
/** How a law coming in or going lands with those who care. */
const LAW_SHOCK = 6
export const BUY_OFF_COST = 15
const BUY_OFF_NEEDS = 20

export class RuleError extends Error {}

export const RULED = {
  laws: { where: { turnRepealed: null }, orderBy: { turnEnacted: 'asc' as const } },
  matters: { where: { outcome: null } },
  leaderCharacter: { select: { id: true, name: true, relationships: true } },
  members: {
    where: { isAlive: true },
    select: { id: true, name: true, importance: true, description: true, goals: true, disposition: true, factionRole: true, locationId: true },
    orderBy: { id: 'asc' as const },
  },
} satisfies Prisma.FactionInclude
export type Ruled = Prisma.FactionGetPayload<{ include: typeof RULED }>
type Member = Ruled['members'][number]

export interface Ruling {
  db: Db
  turn: number
  dryRun?: boolean
  causes?: CauseRef[]
}

export const loyaltyOf = (npc: { disposition: unknown }) => (parseDisposition(npc.disposition) ?? NEUTRAL_DISPOSITION).loyalty

/** Move somebody's loyalty, on the row and on the copy in hand. */
export async function sway(r: Ruling, npc: Member, delta: number): Promise<void> {
  const held = parseDisposition(npc.disposition) ?? NEUTRAL_DISPOSITION
  const disposition = { ...held, loyalty: clamp(held.loyalty + delta, 0, 100) }
  if (disposition.loyalty === held.loyalty) return
  npc.disposition = disposition
  if (!r.dryRun) await r.db.nPC.update({ where: { id: npc.id }, data: { disposition } })
}

export const followers = (f: Ruled) => f.members.filter((m) => m.factionRole !== 'LEADER')
export const npcLeader = (f: Ruled) => (f.leaderCharacterId ? undefined : f.members.find((m) => m.factionRole === 'LEADER'))

/** What a member feels toward a player who leads them follows how they are ruled. */
async function resent(r: Ruling, f: Ruled, npc: Member, delta: Parameters<typeof feel>[1], why: string): Promise<void> {
  const leader = f.leaderCharacter
  if (!leader) return
  const map = { ...regardMap(leader.relationships) }
  map[npc.id] = feel(map[npc.id], delta, why)
  leader.relationships = map as unknown as Prisma.JsonObject
  if (!r.dryRun) await r.db.character.update({ where: { id: leader.id }, data: { relationships: map as unknown as Prisma.InputJsonObject } })
}

const news = (f: Ruled, field: string, previousValue: string, newValue: string, reason: string, over: Partial<WorldChange> = {}): WorldChange => ({
  entityType: 'FACTION', entityId: f.id, entityName: f.name, campaignId: f.campaignId,
  field, previousValue, newValue, reason, significant: true, importance: 'NORMAL', ...over,
})

/** Bring a law in, or strike one down. Throws RuleError when it cannot be done. */
export async function changeLaw(r: Ruling, f: Ruled, kind: FactionLawKind, enact: boolean, asked = false): Promise<WorldChange[]> {
  const law = LAWS[kind]
  const standing = f.laws.find((l) => l.kind === kind)
  if (enact === Boolean(standing)) throw new RuleError(enact ? 'That is already the law' : 'That is not the law here')
  const replaced = enact ? f.laws.find((l) => l.kind === law.against) : undefined
  const ending = enact ? replaced : standing
  if (ending && !asked && r.turn - ending.turnEnacted < LAW_SETTLES) {
    throw new RuleError(`${LAWS[ending.kind].label} came in too recently to be undone`)
  }
  if (enact && !replaced && f.laws.length >= MOST_LAWS) throw new RuleError('One more law than people will follow. Strike one down first')

  const changes: WorldChange[] = []
  if (ending) {
    f.laws = f.laws.filter((l) => l.id !== ending.id)
    if (!r.dryRun) await r.db.factionLaw.update({ where: { id: ending.id }, data: { turnRepealed: r.turn } })
    changes.push(news(f, 'lawRepealed', ending.kind, 'none', `${f.name} has done away with ${LAWS[ending.kind].label.toLowerCase()}`, { causes: r.causes ?? [] }))
  }
  if (enact) {
    f.laws = [...f.laws, r.dryRun
      ? { id: kind, factionId: f.id, kind, turnEnacted: r.turn, turnRepealed: null }
      : await r.db.factionLaw.create({ data: { factionId: f.id, kind, turnEnacted: r.turn } })]
    changes.push(news(f, 'lawEnacted', replaced?.kind ?? 'none', kind, `${f.name} now lives under ${law.label.toLowerCase()}. ${law.does}`, { causes: r.causes ?? [] }))
  }
  for (const npc of followers(f)) {
    const camp = campOf(npc)
    await sway(r, npc, LAW_SHOCK * ((enact ? feelsAbout(camp, kind) : 0) - (ending ? feelsAbout(camp, ending.kind) : 0)))
  }
  return changes
}

/** Pure: whom somebody would stand behind if it came to a contest. */
export function sideOf(f: Ruled, npc: Member, challenger: Member): 'LEADER' | 'CHALLENGER' | null {
  if (npc.id === challenger.id) return 'CHALLENGER'
  const personal = f.leaderCharacter ? clamp(regard(regardMap(f.leaderCharacter.relationships)[npc.id]) / 2, -25, 25) : 0
  const loyalty = loyaltyOf(npc) + personal
  if (loyalty >= 50) return 'LEADER'
  return loyalty < 40 || campOf(npc) === campOf(challenger) ? 'CHALLENGER' : null
}

/** Pure: does the leader keep their place? */
export function leaderHolds(f: Ruled, challenger: Member): boolean {
  const weigh = (side: 'LEADER' | 'CHALLENGER') =>
    followers(f).filter((m) => sideOf(f, m, challenger) === side).reduce((sum, m) => sum + m.importance, 0)
  const seat = (npcLeader(f)?.importance ?? 3) + (f.stability >= 60 ? 2 : f.stability >= 34 ? 1 : 0)
  return weigh('LEADER') + seat >= weigh('CHALLENGER') + 1
}

async function setStats(r: Ruling, f: Ruled, delta: { stability?: number; resources?: number }): Promise<void> {
  f.stability = clamp(f.stability + (delta.stability ?? 0), 0, 100)
  f.resources = clamp(f.resources + (delta.resources ?? 0), 0, 100)
  if (!r.dryRun) await r.db.faction.update({ where: { id: f.id }, data: { stability: f.stability, resources: f.resources } })
}

async function leaves(r: Ruling, f: Ruled, npc: Member, causes: CauseRef[]): Promise<WorldChange> {
  f.members = f.members.filter((m) => m.id !== npc.id)
  if (!r.dryRun) await r.db.nPC.update({ where: { id: npc.id }, data: { factionId: null, factionRole: null } })
  return {
    entityType: 'NPC', entityId: npc.id, entityName: npc.name, campaignId: f.campaignId, field: 'allegiance',
    previousValue: f.name, newValue: '(none)', reason: `${npc.name} is no longer welcome in ${f.name}`,
    significant: true, importance: 'NORMAL', originLocationId: npc.locationId, relatedIds: [f.id], causes,
  }
}

/** Hand the faction to one of its own. */
export async function handOver(r: Ruling, f: Ruled, successor: Member, causes: CauseRef[]): Promise<WorldChange> {
  const former = npcLeader(f)
  if (!r.dryRun) {
    await r.db.faction.update({ where: { id: f.id }, data: { leaderCharacterId: null } })
    await r.db.nPC.updateMany({ where: { factionId: f.id, factionRole: 'LEADER' }, data: { factionRole: 'MEMBER' } })
    await r.db.nPC.update({ where: { id: successor.id }, data: { factionId: f.id, factionRole: 'LEADER' } })
  }
  if (former) former.factionRole = 'MEMBER'
  successor.factionRole = 'LEADER'
  const lost = f.leaderCharacter?.id ?? former?.id
  f.leaderCharacterId = null
  f.leaderCharacter = null
  return {
    entityType: 'NPC', entityId: successor.id, entityName: successor.name, campaignId: f.campaignId, field: 'factionRole',
    previousValue: 'MEMBER', newValue: 'LEADER', reason: `${successor.name} now leads ${f.name}`,
    significant: true, importance: 'MAJOR', originLocationId: successor.locationId, relatedIds: [f.id, ...(lost ? [lost] : [])], causes,
  }
}

/** The leader's word on what is before them. Null when they never gave one. */
export async function answerMatter(r: Ruling, f: Ruled, matter: FactionMatter, answer: Answer | null): Promise<WorldChange[]> {
  const npc = f.members.find((m) => m.id === matter.npcId)
  const settle = async (outcome: FactionMatterOutcome) => {
    f.matters = f.matters.filter((m) => m.id !== matter.id)
    if (r.dryRun) return
    const { count } = await r.db.factionMatter.updateMany({ where: { id: matter.id, outcome: null }, data: { outcome, turnSettled: r.turn } })
    if (count === 0) throw new RuleError('That has already been settled')
  }
  // They died, left, or came to lead it some other way first.
  if (!npc || npc.factionRole === 'LEADER') {
    await settle('LAPSED')
    return []
  }

  if (matter.kind === 'PETITION') {
    if (answer !== null && !(answer in PETITION_ANSWERS)) throw new RuleError('That is no answer to this')
    const law = matter.law!
    const asked = describePetition(law, matter.repeal)
    const causes: CauseRef[] = [{ type: 'faction.petition', target: [f.id] }]
    if (answer === 'GRANT') {
      const changed = f.laws.some((l) => l.kind === law) !== matter.repeal ? [] : await changeLaw({ ...r, causes }, f, law, !matter.repeal, true)
      await settle('GRANTED')
      await sway(r, npc, 10)
      await resent(r, f, npc, { trust: 8, respect: 4 }, `granted them ${asked}`)
      return changed
    }
    await settle(answer === null ? 'LAPSED' : 'REFUSED')
    const camp = campOf(npc)
    for (const other of followers(f)) if (other.id !== npc.id && campOf(other) === camp) await sway(r, other, -4)
    await sway(r, npc, answer === null ? -12 : -10)
    await resent(r, f, npc, { trust: -8, tension: 6 }, answer === null ? `never answered when they asked for ${asked}` : `refused them ${asked}`)
    return [news(f, 'petitionRefused', asked, npc.name, `${f.name} would not hear of ${asked}, which ${npc.name} had asked for`, {
      significant: false, relatedIds: [npc.id], originLocationId: npc.locationId, causes,
    })]
  }

  if (answer !== null && !(answer in CHALLENGE_ANSWERS)) throw new RuleError('That is no answer to this')
  const causes: CauseRef[] = [{ type: 'faction.challenge', target: [f.id] }]
  const settled = (outcome: FactionMatterOutcome, reason: string) =>
    news(f, 'challengeSettled', npc.name, outcome, reason, { importance: 'MAJOR', relatedIds: [npc.id], originLocationId: npc.locationId, causes })
  const then: CauseRef[] = [{ type: 'faction.challengeSettled', target: [f.id], within: 0 }]

  if (answer === 'BUY_OFF') {
    if (f.resources < BUY_OFF_NEEDS) throw new RuleError('There is not enough in the stores to tempt anybody')
    await settle('BOUGHT_OFF')
    await setStats(r, f, { resources: -BUY_OFF_COST })
    await sway(r, npc, 55 - loyaltyOf(npc))
    return [settled('BOUGHT_OFF', `${npc.name} has dropped their claim to lead ${f.name}, and is richer for it`)]
  }
  if (answer === 'CAST_OUT') {
    await settle('CAST_OUT')
    for (const other of followers(f)) if (other.id !== npc.id && sideOf(f, other, npc) === 'CHALLENGER') await sway(r, other, -10)
    await setStats(r, f, { stability: -6 })
    await resent(r, f, npc, { trust: -30, tension: 25 }, `cast them out of ${f.name}`)
    return [settled('CAST_OUT', `${npc.name} has been cast out of ${f.name} for trying to lead it`), await leaves(r, f, npc, then)]
  }
  if (answer !== 'STEP_DOWN' && leaderHolds(f, npc)) {
    await settle('HELD')
    await setStats(r, f, { stability: -3 })
    await resent(r, f, npc, { trust: -20, tension: 15, respect: 5 }, `beat them when they tried to lead ${f.name}`)
    return [settled('HELD', `${npc.name} tried to take over ${f.name} and found too few behind them`), await leaves(r, f, npc, then)]
  }
  await settle(answer === 'STEP_DOWN' ? 'STEPPED_DOWN' : 'OUSTED')
  await setStats(r, f, { stability: answer === 'STEP_DOWN' ? -2 : -8 })
  const former = f.leaderCharacter?.name ?? npcLeader(f)?.name
  await sway(r, npc, 70 - loyaltyOf(npc))
  return [
    settled(
      answer === 'STEP_DOWN' ? 'STEPPED_DOWN' : 'OUSTED',
      answer === 'STEP_DOWN' ? `${former ?? 'The leader'} has given up ${f.name} to ${npc.name}` : `${former ?? 'The leader'} has been thrown out as leader of ${f.name}`
    ),
    await handOver(r, f, npc, then),
  ]
}

export interface RuleSheet {
  faction: { id: string; name: string; goal: string }
  /** Whether whoever is looking may decide anything. */
  yours: boolean
  laws: Array<{ kind: FactionLawKind; label: string; does: string; pleases: string[]; angers: string[]; standing: boolean; replaces: string | null }>
  people: Array<{ id: string; name: string; camp: Camp; mood: string }>
  camps: Array<{ camp: Camp; label: string; wants: string }>
  matter: {
    id: string
    who: string
    says: string
    sides: { withYou: string[]; withThem: string[]; undecided: string[] } | null
    answers: Array<{ answer: Answer; label: string; means: string }>
  } | null
  past: Array<{ id: string; text: string; outcome: string }>
}

export async function ruleSheet(db: Db, factionId: string, yours: boolean): Promise<RuleSheet> {
  const f = await db.faction.findUniqueOrThrow({ where: { id: factionId }, include: RULED })
  const past = await db.factionMatter.findMany({
    where: { factionId, outcome: { not: null } }, include: { npc: { select: { name: true } } }, orderBy: [{ turnSettled: 'desc' }, { id: 'asc' }], take: 6,
  })
  const open = f.matters[0]
  const npc = open && f.members.find((m) => m.id === open.npcId)
  const camps = (list: Camp[]) => list.map((c) => CAMPS[c].label)
  const names = (side: ReturnType<typeof sideOf>) =>
    npc ? followers(f).filter((m) => m.id !== npc.id && sideOf(f, m, npc) === side).map((m) => m.name) : []
  const answers = open?.kind === 'PETITION' ? PETITION_ANSWERS : CHALLENGE_ANSWERS
  return {
    faction: { id: f.id, name: f.name, goal: f.goal },
    yours,
    laws: LAW_KINDS.map((kind) => ({
      kind, label: LAWS[kind].label, does: LAWS[kind].does, pleases: camps(LAWS[kind].pleases), angers: camps(LAWS[kind].angers),
      standing: f.laws.some((l) => l.kind === kind),
      replaces: f.laws.some((l) => l.kind === LAWS[kind].against) ? LAWS[LAWS[kind].against!].label : null,
    })),
    people: followers(f).map((m) => ({ id: m.id, name: m.name, camp: campOf(m), mood: moodOf(loyaltyOf(m)) })),
    camps: (Object.keys(CAMPS) as Camp[]).map((camp) => ({ camp, ...CAMPS[camp] })),
    matter: open && npc
      ? {
          id: open.id,
          who: npc.name,
          says: open.kind === 'PETITION' ? `asks for ${describePetition(open.law!, open.repeal)}.` : `means to lead ${f.name} instead of you.`,
          sides: open.kind === 'CHALLENGE' ? { withYou: names('LEADER'), withThem: names('CHALLENGER'), undecided: names(null) } : null,
          answers: (Object.entries(answers) as Array<[Answer, string]>).map(([answer, label]) => ({ answer, label, means: ANSWER_MEANS[answer] })),
        }
      : null,
    past: past.map((m) => ({
      id: m.id,
      text: m.kind === 'PETITION' ? `${m.npc.name} asked for ${describePetition(m.law!, m.repeal)}` : `${m.npc.name} tried to take over`,
      outcome: OUTCOMES[m.outcome!],
    })),
  }
}
