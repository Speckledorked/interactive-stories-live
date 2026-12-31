// src/lib/game/cronHeartbeat.ts
// Real-time pacing backstop for the world tick (see WorldMeta.lastRealTimeTickAt).
// Play itself banks in-game hours from the AI's reported time_passage each
// resolution — but a campaign nobody visits has nothing banking for it, so
// its world-turn accumulator freezes at whatever it was when everyone
// left. This is a pure idle backstop, not an add-on to active play: it
// tops the accumulator up to real elapsed time, banking only the GAP
// between real hours passed and what play already banked since the last
// sweep. A quiet campaign gets real time banked outright; an
// actively-played one gets nothing extra once play has already kept pace
// with (or outrun) the real clock. That netting is about PACING only: the
// campaign's clock itself always runs (liveGameHours). Pure; the DB read/write lives in
// realTime.ts.

/**
 * Default in-game hours banked per real hour, for a campaign that has not
 * set its own rate (Campaign.timeScaleHoursPerRealHour).
 *
 * Left at 1 deliberately. It is the rate every existing campaign has
 * always run at, and raising the default would silently accelerate worlds
 * whose owners never asked for it — seasons, clocks and faction schemes
 * all derive from the hours this banks. A campaign that wants a year of
 * fiction to pass in a fortnight opts in; nothing is re-paced behind its
 * back.
 */
export const DEFAULT_HOURS_PER_REAL_HOUR = 1

/**
 * The rate a campaign's clock runs at. Null/undefined uses the default. A
 * non-finite or non-positive value is treated as unset rather than obeyed:
 * zero would freeze a world's clock permanently and a negative one would run
 * it backwards, and neither is a thing a caller means on purpose.
 */
export function hoursPerRealHour(rate: number | null | undefined): number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_HOURS_PER_REAL_HOUR
}

/**
 * What the campaign's clock reads right now: the stored total plus the real
 * time since it was last written (see realTime.ts, which writes it). A world
 * that has never been stamped has no start to count from.
 */
export function liveGameHours(
  worldMeta: { totalElapsedGameHours: number; lastRealTimeTickAt: Date | null } | null | undefined,
  rate: number | null | undefined,
  now: Date = new Date()
): number {
  if (!worldMeta) return 0
  return worldMeta.totalElapsedGameHours + computeHeartbeatBankedHours(worldMeta.lastRealTimeTickAt, now, 0, rate)
}

/**
 * How many in-game hours to bank for a campaign given when it was last
 * swept and how many hours play itself already banked since then. Null
 * (never swept before) banks nothing — there's no backlog to make up for
 * time before the cron existed, and banking a huge one-time jump on first
 * sweep would fire an unearned world turn.
 */
export function computeHeartbeatBankedHours(
  lastRealTimeTickAt: Date | null,
  now: Date,
  hoursBankedSincePreviousTick: number = 0,
  /**
   * In-game hours per real hour for THIS campaign; see hoursPerRealHour.
   */
  rate?: number | null
): number {
  if (!lastRealTimeTickAt) return 0
  const elapsedMs = now.getTime() - lastRealTimeTickAt.getTime()
  if (elapsedMs <= 0) return 0
  const elapsedHours = elapsedMs / (1000 * 60 * 60)
  const idleTarget = elapsedHours * hoursPerRealHour(rate)
  return Math.max(0, idleTarget - hoursBankedSincePreviousTick)
}
