// src/lib/game/tick/placeKnowledgeTick.ts
//
// Characters keep track of the places they are in and the news that has
// reached them (placeKnowledge.ts). Runs right after tickInformation, which
// decides who has heard what this turn.

// roster-exempt: driven by where player characters are and what they heard.

import type { TickContext, TickHandlerResult } from './types'
import { learnPlaces } from '../placeKnowledge'

export async function tickPlaceKnowledge(ctx: TickContext): Promise<TickHandlerResult> {
  if (!ctx.dryRun) await learnPlaces(ctx.db as Parameters<typeof learnPlaces>[0], ctx.campaignId, ctx.turnNumber)
  return { changes: [] }
}
