// src/lib/game/__tests__/cronHeartbeat.test.ts
import { describe, it, expect } from 'vitest'
import { computeHeartbeatBankedHours, liveGameHours } from '../cronHeartbeat'

describe('computeHeartbeatBankedHours', () => {
  const now = new Date('2026-07-17T12:00:00Z')

  it('banks nothing on the first-ever sweep (no backlog for time before the cron existed)', () => {
    expect(computeHeartbeatBankedHours(null, now)).toBe(0)
  })

  it('banks the exact real hours elapsed at a 1:1 rate', () => {
    const lastTick = new Date('2026-07-16T12:00:00Z') // 24h ago
    expect(computeHeartbeatBankedHours(lastTick, now)).toBe(24)
  })

  it('banks a fraction of an hour proportionally', () => {
    const lastTick = new Date('2026-07-17T11:30:00Z') // 30 min ago
    expect(computeHeartbeatBankedHours(lastTick, now)).toBe(0.5)
  })

  it('never banks negative hours if lastRealTimeTickAt is somehow in the future', () => {
    const future = new Date('2026-07-18T00:00:00Z')
    expect(computeHeartbeatBankedHours(future, now)).toBe(0)
  })

  it('banks nothing when play already banked the full real-time gap (fully played)', () => {
    const lastTick = new Date('2026-07-16T12:00:00Z') // 24h ago
    expect(computeHeartbeatBankedHours(lastTick, now, 24)).toBe(0)
  })

  it('banks nothing when play banked MORE than the real-time gap (outrun the clock)', () => {
    const lastTick = new Date('2026-07-16T12:00:00Z') // 24h ago
    expect(computeHeartbeatBankedHours(lastTick, now, 40)).toBe(0)
  })

  it('tops up only the remainder when play partially covered the gap', () => {
    const lastTick = new Date('2026-07-16T12:00:00Z') // 24h ago
    expect(computeHeartbeatBankedHours(lastTick, now, 10)).toBe(14)
  })

  it('banks the full elapsed amount when the campaign was not played at all', () => {
    const lastTick = new Date('2026-07-16T12:00:00Z') // 24h ago
    expect(computeHeartbeatBankedHours(lastTick, now, 0)).toBe(24)
  })
})

describe('per-campaign time scale', () => {
  const twoHoursAgo = (now: Date) => new Date(now.getTime() - 2 * 60 * 60 * 1000)

  it('banks at the default rate when a campaign sets none', () => {
    const now = new Date('2026-01-01T12:00:00Z')
    for (const unset of [null, undefined]) {
      expect(computeHeartbeatBankedHours(twoHoursAgo(now), now, 0, unset)).toBeCloseTo(2)
    }
  })

  it('banks a year of fiction in a fortnight at 24x', () => {
    // The point of making this configurable: at the default of 1, a year of
    // in-world time costs a year of real time and no campaign ever reaches
    // a changing season.
    const now = new Date('2026-01-01T12:00:00Z')
    expect(computeHeartbeatBankedHours(twoHoursAgo(now), now, 0, 24)).toBeCloseTo(48)

    const realHoursForAYear = (365 * 24) / 24
    expect(realHoursForAYear / 24).toBeCloseTo(15.2, 1)
  })

  it('still subtracts what play already banked, whatever the rate', () => {
    // The rate scales the idle TARGET, not the top-up. An actively played
    // campaign that has already outrun the clock gets nothing extra, which
    // is what keeps this a backstop rather than a multiplier on play.
    const now = new Date('2026-01-01T12:00:00Z')
    expect(computeHeartbeatBankedHours(twoHoursAgo(now), now, 10, 24)).toBeCloseTo(38)
    expect(computeHeartbeatBankedHours(twoHoursAgo(now), now, 100, 24)).toBe(0)
  })

  it('treats a nonsense rate as unset rather than obeying it', () => {
    // Zero would freeze a world's clock for good and a negative one would
    // run it backwards. Neither is something a caller means.
    const now = new Date('2026-01-01T12:00:00Z')
    for (const bad of [0, -5, NaN, Infinity]) {
      expect(computeHeartbeatBankedHours(twoHoursAgo(now), now, 0, bad)).toBeCloseTo(2)
    }
  })
})

describe('liveGameHours', () => {
  const now = new Date('2026-07-17T12:30:00Z')
  const stamped = new Date('2026-07-17T06:00:00Z')

  it('reads the stored total plus the time since it was stored, at the campaign rate', () => {
    const worldMeta = { totalElapsedGameHours: 100, lastRealTimeTickAt: stamped }
    expect(liveGameHours(worldMeta, null, now)).toBeCloseTo(106.5)
    expect(liveGameHours(worldMeta, 30, now)).toBeCloseTo(295)
  })

  it('has nothing to add to a clock that was never started', () => {
    expect(liveGameHours({ totalElapsedGameHours: 100, lastRealTimeTickAt: null }, null, now)).toBe(100)
    expect(liveGameHours(null, null, now)).toBe(0)
  })
})
