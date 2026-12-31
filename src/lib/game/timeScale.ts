// src/lib/game/timeScale.ts
// How fast a campaign's calendar runs while nobody is playing. The number
// stored is in-game hours per real hour, which is the same as in-game days
// per real day. Pure, so the admin page can use it.

/** Null is the default rate: a day for a day. */
export const TIME_SCALE_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: 1 / 24, label: 'Nearly still: about an hour a day' },
  { value: null, label: 'Real time: a day for a day (default)' },
  { value: 7, label: 'Fast: about a week a day' },
  { value: 30, label: 'Very fast: about a month a day' },
]

/** A month a real hour. Guards a typo costing a campaign a decade overnight. */
export const MAX_TIME_SCALE = 24 * 30

/** Zero would freeze a world for good and a negative would run it backwards. */
export function isValidTimeScale(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_TIME_SCALE
}

/** Names the rate, including one set through the API that matches no option. */
export function timeScaleLabel(value: number | null | undefined): string {
  const rate = value === 1 ? null : value ?? null
  return (
    TIME_SCALE_OPTIONS.find((option) => option.value === rate)?.label ??
    `Custom: ${Number(rate!.toFixed(2))} in-game days a day`
  )
}
