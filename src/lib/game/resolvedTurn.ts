// src/lib/game/resolvedTurn.ts
// The record that a turn has happened (#635).
//
// A turn reaches the world once. Its changes, its narration, the end of its
// exchange and the clock are saved in one transaction, and the first thing in
// that transaction is a row here, unique to the scene and the exchange. So
// whichever attempt saves first is the turn, and any other finds the row
// already there and saves nothing.
//
// The row also keeps what the follow-ups need (turnFollowUps.ts). An attempt
// that dies partway through them is picked up from where it stopped, with the
// narration the changes came from.

import type { DeathSave } from './deathSaves'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { AppliedWorldUpdates } from './stateUpdater'
import type { ActionMechanics } from './resolution'
import type { AdherenceResult } from './outcomeAdherence'
import type { AIGMResponse } from '@/lib/contract/narration'
import type { MoveVarietyResult } from './moveVariety'
import type { WorldStateSnapshot } from './world-state-tracker'

/** Another attempt at this turn has already saved it. */
export class TurnAlreadySaved extends Error {
  constructor() {
    super('This turn has already been saved')
    this.name = 'TurnAlreadySaved'
  }
}

/** What a turn told and did. Kept as JSON until its follow-ups are done. */
export interface TurnStory {
  /** The narrator's answer, as it was applied, and how well it kept to the dice. */
  response: AIGMResponse & { _outcomeAdherence?: AdherenceResult }
  applied: AppliedWorldUpdates
  /** The world before, to show what changed. */
  before: WorldStateSnapshot
  rolls: ActionMechanics[]
  deathSaves?: DeathSave[]
  /** Why nothing was rolled, when it should have been. */
  diceTrouble: string | null
  moveVariety: MoveVarietyResult
  beats: string[]
  /** The actions this turn answered. */
  actionIds: string[]
  witnessCharacterIds: string[]
  sceneNumber: number
  firstExchange: boolean
  /** WorldMeta.currentTurnNumber as the turn began. */
  currentTurn: number
  simulationTurn: number
  inGameDayNumber: number
  inGameDate: string
  hours: number
  duration: string | null
}

export interface SavedTurn {
  id: string
  campaignId: string
  sceneId: string
  /** Follow-ups already begun, by name. */
  begun: string[]
  turn: TurnStory
}

// Longer than the worker that resolves turns can live (maxDuration in
// api/internal/resolve-job), counted from when the attempt started, and
// shorter than the queue waits before trying again (RUNNING_STALE_MS).
const ABANDONED_MS = 5.5 * 60 * 1000

/** Takes the turn for this attempt. Waits for any other attempt that is
 *  saving it now, and throws if that one succeeds. */
export async function claimTurn(
  tx: Prisma.TransactionClient,
  turn: { id: string; campaignId: string; sceneId: string; exchangeNumber: number; startedAt: Date }
): Promise<void> {
  const { id, campaignId, sceneId, exchangeNumber, startedAt } = turn
  const taken = await tx.resolvedTurn.createMany({
    data: { id, campaignId, sceneId, exchangeNumber, workedOnAt: startedAt },
    skipDuplicates: true,
  })
  if (taken.count === 0) throw new TurnAlreadySaved()
}

export async function keepStory(tx: Prisma.TransactionClient, id: string, story: TurnStory): Promise<void> {
  await tx.resolvedTurn.update({ where: { id }, data: { story: story as unknown as Prisma.InputJsonValue } })
}

/** Takes over the oldest turn in this scene whose follow-ups were left
 *  unfinished, if nobody is on it. */
export async function takeUnfinishedTurn(sceneId: string, now: Date): Promise<SavedTurn | null> {
  const free = {
    sceneId,
    finishedAt: null,
    OR: [{ workedOnAt: null }, { workedOnAt: { lt: new Date(now.getTime() - ABANDONED_MS) } }],
  }
  const row = await prisma.resolvedTurn.findFirst({ where: free, orderBy: { exchangeNumber: 'asc' } })
  if (!row) return null
  const taken = await prisma.resolvedTurn.updateMany({ where: { ...free, id: row.id }, data: { workedOnAt: now } })
  if (taken.count === 0) return null
  return { id: row.id, campaignId: row.campaignId, sceneId, begun: row.begun, turn: row.story as unknown as TurnStory }
}

export async function beginStep(id: string, name: string): Promise<void> {
  await prisma.resolvedTurn.update({ where: { id }, data: { begun: { push: name } } })
}

/** Done with. The row stays, since it is what stops the turn happening again;
 *  the story is in the scene by now. */
export async function finishTurn(id: string): Promise<void> {
  await prisma.resolvedTurn.update({
    where: { id },
    data: { finishedAt: new Date(), workedOnAt: null, story: Prisma.DbNull },
  })
}

/** Lets go of a turn this attempt could not finish, so the next one can. */
export async function letGoOfTurn(id: string): Promise<void> {
  await prisma.resolvedTurn.update({ where: { id }, data: { workedOnAt: null } })
}
