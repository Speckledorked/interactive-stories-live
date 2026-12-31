// Calling in what a player character owes, and what comes of answering or
// not.
//
// debts.ts writes down who owes whom. This is the other half: whoever is
// owed asks for something, in a scene or on their own account between scenes
// (tick/favorTick.ts). Honoring it earns their trust. Refusing it, or never
// answering, costs their trust and any standing with their faction. A debt
// nobody ever called in just ends when it ends.

import type { Debt, DebtOutcome, Prisma } from '@prisma/client'
import { feel, importanceForRegard, type RegardMap } from './regard'
import { STANDING_MAX, STANDING_MIN } from './standing'
import type { CauseRef } from './tick/causes'
import type { WorldChange } from './tick/types'

type Db = Prisma.TransactionClient
const MAX_TEXT = 300
const EVENT_TEXT = 120

/** Scenes a player can leave a called-in favor unanswered. */
export const TIME_TO_ANSWER = 4

export interface Debtor {
  campaignId: string
  character: { id: string; name: string; locationId?: string | null }
  /** The character's feelings map, changed in place. */
  relationships: RegardMap
  /** People whose feelings the scene itself already moved. They are not moved twice. */
  moved?: ReadonlySet<string>
  origin?: WorldChange['origin']
}
type Owed = Pick<Debt, 'id' | 'counterpartyId' | 'counterpartyName' | 'counterpartyType' | 'description' | 'asks' | 'calledTurn'>

/** What an ending does to whoever was owed. Forgiving or trading it away moves nobody. */
const FELT: Partial<Record<DebtOutcome, { trust: number; respect: number; tension: number }>> = {
  HONORED: { trust: 15, respect: 10, tension: -5 },
  REFUSED: { trust: -25, respect: -10, tension: 20 },
  IGNORED: { trust: -25, respect: -20, tension: 10 },
}

/** Somebody asks for what they are owed. Asking again changes what they want, and starts the wait over. */
export async function callIn(
  db: Db, who: Pick<Debtor, 'campaignId' | 'character' | 'origin'>, debt: Owed, asks: string, turn: number, scene: number,
  over: { why?: string; causes?: CauseRef[]; told?: boolean } = {}
): Promise<WorldChange[]> {
  const wants = asks.trim().slice(0, MAX_TEXT)
  await db.debt.update({
    where: { id: debt.id }, data: { asks: wants, calledTurn: turn, calledAtScene: scene, calledToldAt: over.told ? new Date() : null },
  })
  if (!debt.counterpartyId) return []
  return [{
    entityType: debt.counterpartyType === 'faction' ? 'FACTION' : 'NPC', entityId: debt.counterpartyId, entityName: debt.counterpartyName, campaignId: who.campaignId,
    field: 'favorCalled', previousValue: debt.description.slice(0, EVENT_TEXT), newValue: wants.slice(0, EVENT_TEXT),
    reason: `${debt.counterpartyName} called in what ${who.character.name} owes, wanting them to ${wants}${over.why ? `: ${over.why}` : ''}`,
    // Between the two of them. Kept so what comes of it can be traced back.
    significant: false, importance: 'NORMAL', originLocationId: who.character.locationId ?? null, relatedIds: [who.character.id],
    causes: over.causes ?? [], ...(who.origin ? { origin: who.origin } : {}),
  }]
}

/**
 * End a debt a character owed. Only one that was called in moves anybody.
 * The caller owns the character row and saves `relationships`.
 */
export async function settleFavor(db: Db, who: Debtor, debt: Owed, outcome: DebtOutcome | null, text: string, scene: number): Promise<WorldChange[]> {
  await db.debt.update({
    where: { id: debt.id }, data: { status: 'RESOLVED', outcome, resolution: text.slice(0, MAX_TEXT), turnResolved: scene, resolvedAt: new Date() },
  })
  const felt = outcome && FELT[outcome]
  if (!felt || debt.calledTurn === null || !debt.counterpartyId) return []
  const { character } = who
  const isFaction = debt.counterpartyType === 'faction'
  const honored = outcome === 'HONORED'
  const asked = debt.asks ?? debt.description

  const holder = await db.nPC.findFirst({
    where: isFaction ? { factionId: debt.counterpartyId, factionRole: 'LEADER', isAlive: true } : { id: debt.counterpartyId, isAlive: true },
    select: { id: true, importance: true }, orderBy: [{ importance: 'desc' }, { id: 'asc' }],
  })
  if (holder && !who.moved?.has(holder.id)) {
    const next = feel(who.relationships[holder.id], felt, `${honored ? 'did' : outcome === 'REFUSED' ? 'refused to do' : 'never answered about'} what they owed: ${asked}`)
    who.relationships[holder.id] = next
    if (importanceForRegard(next) > holder.importance) await db.nPC.update({ where: { id: holder.id }, data: { importance: importanceForRegard(next) } })
  }
  if (isFaction) {
    const key = { characterId_factionId: { characterId: character.id, factionId: debt.counterpartyId } }
    const before = (await db.factionStanding.findUnique({ where: key }))?.value ?? 0
    const value = Math.max(STANDING_MIN, Math.min(STANDING_MAX, before + (honored ? 1 : -1)))
    if (value !== before) await db.factionStanding.upsert({ where: key, create: { campaignId: who.campaignId, characterId: character.id, factionId: debt.counterpartyId, value }, update: { value } })
  }
  return [{
    entityType: 'CHARACTER', entityId: character.id, entityName: character.name, campaignId: who.campaignId,
    field: honored ? 'favorRepaid' : 'favorRefused', previousValue: asked.slice(0, EVENT_TEXT), newValue: debt.counterpartyName,
    reason: honored ? `${character.name} repaid ${debt.counterpartyName}, who had asked them to ${asked}`
      : outcome === 'REFUSED' ? `${character.name} refused ${debt.counterpartyName}, who had called in a favor and asked them to ${asked}`
      : `${character.name} never answered ${debt.counterpartyName}, who had called in a favor and asked them to ${asked}`,
    significant: true, importance: 'NORMAL', originLocationId: character.locationId ?? null, relatedIds: [debt.counterpartyId],
    ...(who.origin ? { origin: who.origin } : {}),
  }]
}

export interface Wanting {
  asks: string
  /** What moved them, for the record. */
  why: string
  /** They cannot wait. */
  urgent: boolean
  causes?: CauseRef[]
}

/** What somebody owed is up against just now. Names of anybody the table has not heard of are left out. */
export interface Trouble {
  /** Under a call to arms: the service itself. */
  levy: boolean
  /** Who their side is at war with. */
  war: { ours: string; oursId: string; enemy: string | null; enemyId: string } | null
  /** A home that is falling apart. */
  home: string | null
  hurt: boolean
  rival: string | null
  poor: boolean
  /** Turned against whoever owes them. */
  bitter: boolean
  /** Always after something. */
  driven: boolean
}

/** Pure. What somebody would call a favor in for, most pressing first. Null when they would sooner keep it. */
export function whatTheyWant(t: Trouble, name: string): Wanting | null {
  const against = (enemy: string | null) => (enemy ? ` against ${enemy}` : '')
  if (t.levy) return { asks: 'report for the service they owe', why: 'its recruiters have run out of patience', urgent: true }
  if (t.war) return {
    asks: `stand with ${t.war.ours} in its war${against(t.war.enemy)}`, why: `${t.war.ours} is at war`, urgent: true,
    causes: [{ type: ['faction.warDeclared', 'faction.warJoined'], involves: [t.war.oursId] }],
  }
  if (t.hurt) return { asks: 'come and see them safe while they are hurt', why: `${name} is hurt`, urgent: true }
  if (t.home) return { asks: `help ${t.home}, which is in a bad way`, why: `${t.home} is falling apart`, urgent: true }
  if (t.poor) return { asks: 'find them money or supplies, soon', why: `${name} is running out of everything`, urgent: false }
  if (t.rival) return { asks: `take their side against ${t.rival}`, why: `${name} and ${t.rival} are at odds`, urgent: false }
  if (t.bitter) return { asks: 'settle what is owed now, on their terms', why: `${name} wants nothing more to do with them`, urgent: false }
  if (t.driven) return { asks: 'do something for them, which they will explain face to face', why: `${name} is after something of their own`, urgent: false }
  return null
}
