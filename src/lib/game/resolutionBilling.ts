// src/lib/game/resolutionBilling.ts
// Scene billing: who pays, how much, and enforcement.
//
// chargeForSceneResolution settles whatever a scene has cost since it was
// last settled. It runs after every resolved turn (resolutionQueue.ts) and
// again when the scene ends, so a scene nobody ends is still paid for. The
// preflight checks run before work starts and never charge.
//
// This charges the REAL, per-call AI cost recorded in AICostEntry (see
// cost-tracker.ts), not a flat guess: the flat $0.25/$0.50/$0.75 table this
// replaced was disconnected from actual spend and could over- or
// under-charge by a wide margin depending on scene length and model mix.

import { playerName } from '@/lib/playerName'
import { roster } from './party'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { platformAdminIds } from '@/lib/auth/platformAdmin'
import { checkBalance, chargeUpTo, recordFreeTurn, formatCurrency } from '@/lib/payment/service'
import { reportError } from '@/lib/monitoring'
import { pluralize } from '@/lib/format'

// What funds hosting, dev time, Stripe's cut and the AI work nobody is billed
// for (the daily world update) on top of the raw token cost. A narrated turn
// costs about 5 cents, so a solo player pays about 15.
const MARGIN_MULTIPLIER = 3

// Whole-cent floor so a cheap scene never rounds down to a free one.
const MIN_CHARGE_CENTS = 5

// The preflight check runs before the scene's FINAL resolution call, whose
// cost isn't recorded yet — this is a conservative overestimate of what one
// more flagship-model call plausibly costs (with margin), so we don't let a
// scene attempt a call its participants can't cover.
const PREFLIGHT_BUFFER_CENTS = 20

// #487: the same conservative single-call figure, for the scene INTRO,
// which happens before any scene row exists to accrue cost against. Named
// separately from the resolution buffer because the two answer different
// questions and will drift apart the moment either call's model changes.
const SCENE_START_ESTIMATE_CENTS = PREFLIGHT_BUFFER_CENTS

export interface BillingResult {
  ok: boolean
  error?: string
  details?: string
  /** Cents owed that the payers' balances could not cover. Written off. */
  shortfallCents?: number
  playerCount?: number
  costPerPlayer?: number
}

/** Pure: raw metered cost (in cents) -> what's actually charged. */
export function meteredChargeCents(rawCostCents: number): number {
  return Math.max(MIN_CHARGE_CENTS, Math.ceil(rawCostCents * MARGIN_MULTIPLIER))
}

type Db = Prisma.TransactionClient

/**
 * The raw AI cost this scene had reached when it was last settled, or null
 * if it never has been. Every charge stamps that figure on its ledger row,
 * so the ledger itself is the record of what is already paid for.
 */
async function lastSettledRawCents(db: Db, sceneId: string, payerIds: string[]): Promise<number | null> {
  const last = await db.transaction.findFirst({
    where: {
      userId: { in: payerIds },
      type: 'DEBIT',
      metadata: { path: ['sceneId'], equals: sceneId },
    },
    orderBy: { createdAt: 'desc' },
    select: { metadata: true },
  })
  const raw = (last?.metadata as { rawCostCents?: unknown } | null)?.rawCostCents
  return typeof raw === 'number' ? raw : null
}

/** Pure: what is still owed on a scene, given what was already settled. */
export function amountDueCents(rawCostCents: number, settledRawCents: number | null): number {
  const settled = settledRawCents === null ? 0 : meteredChargeCents(settledRawCents)
  return Math.max(0, meteredChargeCents(rawCostCents) - settled)
}

async function sumSceneAICostCents(sceneId: string, db: Db = prisma): Promise<number> {
  const result = await db.aICostEntry.aggregate({
    where: { sceneId },
    _sum: { costMicros: true },
  })
  return (result._sum.costMicros || 0) / 10_000 // micros -> cents
}

async function resolvePayerIds(
  sceneId: string,
  scene: { currentExchange: number | null; participants: unknown },
  db: Db = prisma
): Promise<string[]> {
  const participants = roster(scene)
  let payerIds: string[] = participants.userIds || []

  if (payerIds.length === 0) {
    const actions = await db.playerAction.findMany({
      where: { sceneId, exchangeNumber: scene.currentExchange ?? 0 },
      select: { userId: true },
    })
    payerIds = Array.from(new Set(actions.map(a => a.userId)))
  }

  return payerIds
}

/** Whoever runs the site pays for the AI itself, so is never charged to play. */
async function checkPayersCanAfford(
  everyone: string[],
  costPerPlayer: number
): Promise<BillingResult> {
  const free = await platformAdminIds()
  const payerIds = everyone.filter(id => !free.includes(id))
  const payerUsers = await prisma.user.findMany({
    where: { id: { in: payerIds } },
    select: { id: true, name: true },
  })

  const balanceChecks = await Promise.all(
    payerIds.map(async uid => {
      const check = await checkBalance(uid, costPerPlayer)
      const userInfo = payerUsers.find(u => u.id === uid)
      return { ...check, uid, displayName: playerName(userInfo) }
    })
  )

  const skint = balanceChecks.filter(b => !b.sufficient)
  if (skint.length > 0) {
    const names = skint
      .map(b => `${b.displayName} (has ${formatCurrency(b.currentBalance)}, needs ${formatCurrency(costPerPlayer)})`)
      .join(', ')
    return {
      ok: false,
      error: 'Insufficient balance',
      details: `Cannot resolve: ${names}. Ask them to add funds before retrying.`,
    }
  }

  return { ok: true }
}

/**
 * Run BEFORE the scene's final resolution call. The exact cost of that
 * call isn't known yet, so this checks against what's accrued so far this
 * scene plus a conservative buffer — good enough to block an obviously
 * unaffordable attempt before spending on it, without blocking on a number
 * that's still an estimate.
 */
export async function preflightSceneBilling(sceneId: string): Promise<BillingResult> {
  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    select: { currentExchange: true, participants: true },
  })
  if (!scene) return { ok: true, playerCount: 0 }

  const payerIds = await resolvePayerIds(sceneId, scene)
  if (payerIds.length === 0) return { ok: true, playerCount: 0 }

  const costSoFarCents = await sumSceneAICostCents(sceneId)
  const settledRawCents = await lastSettledRawCents(prisma, sceneId, payerIds)
  const estimatedTotalCents = amountDueCents(costSoFarCents, settledRawCents) + PREFLIGHT_BUFFER_CENTS
  const costPerPlayer = Math.ceil(estimatedTotalCents / payerIds.length)

  const affordability = await checkPayersCanAfford(payerIds, costPerPlayer)
  if (!affordability.ok) return affordability
  return { ok: true, playerCount: payerIds.length, costPerPlayer }
}

/**
 * Run BEFORE a player's action is saved, since the last action in a round
 * starts the AI call by itself. Checks only the player acting: someone else
 * at the table running dry should not silence them.
 */
export async function preflightPlayerAction(sceneId: string, userId: string): Promise<BillingResult> {
  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    select: { currentExchange: true, participants: true },
  })
  if (!scene) return { ok: true, playerCount: 0 }

  const payerIds = Array.from(new Set([...(await resolvePayerIds(sceneId, scene)), userId]))
  const rawCostCents = await sumSceneAICostCents(sceneId)
  const settledRawCents = await lastSettledRawCents(prisma, sceneId, payerIds)
  const dueCents = amountDueCents(rawCostCents, settledRawCents) + PREFLIGHT_BUFFER_CENTS
  const costPerPlayer = Math.ceil(dueCents / payerIds.length)

  const check = await checkBalance(userId, costPerPlayer)
  if (!check.sufficient && !(await platformAdminIds()).includes(userId)) {
    return {
      ok: false,
      error: 'Insufficient balance',
      details: `You have ${formatCurrency(check.currentBalance)} and need about ${formatCurrency(costPerPlayer)} to take this turn. Add funds to keep playing.`,
    }
  }
  return { ok: true, playerCount: payerIds.length, costPerPlayer }
}

/**
 * Run BEFORE a scene is created, which is before there is a scene id to
 * bill against — so this takes the intended participants directly.
 *
 * #487: start-scene had no billing hook at all. Only end-scene did, so a
 * player at zero balance could start scenes and run mid-scene exchanges
 * indefinitely, spending real money on every one, and the block landed
 * only at scene end. welcomeCredit.ts's claim that "nothing starts work it
 * cannot pay for" described an intention, not the code.
 *
 * Deliberately an estimate rather than a charge: the intro's real cost is
 * unknown until it has been generated, and it is billed with the scene's
 * first turn. This only refuses to *begin* work
 * that visibly cannot be paid for.
 *
 * Returns ok with playerCount 0 when there is nobody to bill — a scene
 * with no player-owned characters costs the same to run, but there is no
 * balance to check and refusing would block a legitimate GM-only scene.
 */
export async function preflightSceneStart(
  // Optional, because an OPEN scene is started with no roster at all —
  // story/page.tsx calls handleStartNewScene() with no argument and lets
  // the narration choose who is present. That posts `{}`, so the route
  // reads `characterIds` as undefined and passed it straight in here.
  //
  // This parameter was typed `string[]`, which made the crash invisible:
  // the route takes its body from `await request.json()`, so the value is
  // `any` by the time it arrives and TypeScript had nothing to check. The
  // route one line above even writes `characterIds?.length || 0` to log
  // it — the optional chaining was already there, three lines before the
  // unguarded call.
  //
  // The effect was that the DEFAULT way to start a scene — the button on
  // the "No Active Scene" empty state, the first thing a new player ever
  // presses — returned 500 "Failed to create scene" every time, while
  // starting a scene with an explicit roster worked. A player hitting
  // this has no way to begin at all.
  characterIds: string[] | null | undefined,
  requesterUserId: string
): Promise<BillingResult> {
  // The empty case already does the right thing below (no character rows,
  // so the requester becomes the payer); it simply has to be reachable.
  const characters = characterIds?.length
    ? await prisma.character.findMany({
        where: { id: { in: characterIds } },
        select: { userId: true },
      })
    : []

  // Fall back to the requester exactly as end-scene's payer resolution
  // does, so "who pays" has one answer across both ends of a scene.
  const payerIds = Array.from(new Set(characters.map(c => c.userId)))
  const payers = payerIds.length > 0 ? payerIds : [requesterUserId]

  const costPerPlayer = Math.ceil(SCENE_START_ESTIMATE_CENTS / payers.length)
  const affordability = await checkPayersCanAfford(payers, costPerPlayer)
  if (!affordability.ok) return affordability
  return { ok: true, playerCount: payers.length, costPerPlayer }
}

/**
 * Charge for the AI work a scene has done since it was last settled, split
 * across whoever took part. Safe to call repeatedly and concurrently: it
 * holds a per-scene lock, and charges nothing when nothing new is owed.
 *
 * A player who cannot cover their share pays what they have and the rest is
 * written off. The AI spend already happened, and it is not the other
 * players' debt.
 *
 * Never throws. A billing failure must not fail the resolution job, which
 * would retry and narrate the same turn twice.
 */
export async function chargeForSceneResolution(
  campaignId: string,
  sceneId: string
): Promise<BillingResult> {
  try {
    return await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`scene-billing:${sceneId}`}))`

      const scene = await tx.scene.findUnique({
        where: { id: sceneId },
        select: { sceneNumber: true, currentExchange: true, participants: true },
      })
      if (!scene) return { ok: false, error: 'Scene not found' }

      const payerIds = Array.from(new Set(await resolvePayerIds(sceneId, scene, tx))).sort()
      if (payerIds.length === 0) return { ok: true, playerCount: 0, costPerPlayer: 0 }

      const rawCostCents = await sumSceneAICostCents(sceneId, tx)
      const settledRawCents = await lastSettledRawCents(tx, sceneId, payerIds)
      const dueCents = amountDueCents(rawCostCents, settledRawCents)
      if (dueCents === 0) return { ok: true, playerCount: payerIds.length, costPerPlayer: 0 }

      const costPerPlayer = Math.ceil(dueCents / payerIds.length)
      const newRawCents = rawCostCents - (settledRawCents ?? 0)
      const line = `Scene #${scene.sceneNumber} (${payerIds.length} ${pluralize(payerIds.length, 'player')}, AI cost $${(newRawCents / 100).toFixed(4)})`
      const settled = { sceneId, campaignId, rawCostCents }
      const free = await platformAdminIds()
      let shortfallCents = 0
      for (const uid of payerIds) {
        // Still a row, or the next paying player to join would be billed for
        // everything played before they arrived. Nobody else's share grows.
        if (free.includes(uid)) {
          await recordFreeTurn(tx, uid, line, settled)
          continue
        }
        const taken = await chargeUpTo(tx, uid, costPerPlayer, line, settled)
        shortfallCents += costPerPlayer - taken
      }
      if (shortfallCents > 0) {
        console.warn(`Scene ${sceneId}: ${shortfallCents} cents not covered by player balances`)
      }
      return { ok: true, playerCount: payerIds.length, costPerPlayer, shortfallCents }
    })
  } catch (error) {
    await reportError('scene-billing-failed', error, { campaignId, sceneId }).catch(() => {})
    return { ok: false, error: 'Billing failed' }
  }
}
