// src/lib/game/realTime.ts
//
// Puts the real time that has passed onto a campaign's clock.
//
// The stored total only moves when something writes it, so every surface
// that shows the time reads liveGameHours instead, and this writes the same
// number down: once a day from the cron sweep, and whenever a scene opens,
// so the scene starts at the hour the players were just shown.

import { prisma } from '@/lib/prisma'
import { computeHeartbeatBankedHours } from './cronHeartbeat'

export interface RealTimeState {
  lastRealTimeTickAt: Date | null
  hoursBankedSinceLastHeartbeat?: number | null
}

/** Returns the hours added toward the next world turn. */
export async function bankRealTime(
  campaignId: string,
  state: RealTimeState,
  hoursPerRealHour: number | null | undefined,
  now: Date
): Promise<number> {
  const passed = computeHeartbeatBankedHours(state.lastRealTimeTickAt, now, 0, hoursPerRealHour)
  // Pacing is net of what play already banked, so a busy table does not get
  // extra world turns. The clock is not: it runs whether or not anyone plays.
  const towardTurn = computeHeartbeatBankedHours(
    state.lastRealTimeTickAt, now, state.hoursBankedSinceLastHeartbeat ?? 0, hoursPerRealHour
  )
  // Matched on the stamp as read, so two callers cannot bank the same hours.
  const written = await prisma.worldMeta.updateMany({
    where: { campaignId, lastRealTimeTickAt: state.lastRealTimeTickAt },
    data: {
      hoursSinceWorldTurn: { increment: towardTurn },
      totalElapsedGameHours: { increment: passed },
      lastRealTimeTickAt: now,
      hoursBankedSinceLastHeartbeat: 0,
    },
  })
  return written.count > 0 ? towardTurn : 0
}
