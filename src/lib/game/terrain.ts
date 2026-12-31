// What the ground does to whoever is on it. Pure. Ground nobody has described
// does nothing.

import { isSevereWeather } from './tick/weatherTick'
import type { WeatherCondition } from '@prisma/client'

interface Ground {
  /** How many times longer a stretch of road over it takes. */
  slow: number
  /** How many times their strength those holding it fight at. */
  cover: number
  /** Bad weather closes the roads here before it closes them elsewhere. */
  exposed: boolean
}

const OPEN: Ground = { slow: 1, cover: 1, exposed: false }
const GROUND: Record<string, Ground> = {
  coast: OPEN,
  plains: OPEN,
  river: { slow: 1, cover: 1.1, exposed: false },
  forest: { slow: 1.4, cover: 1.15, exposed: false },
  hills: { slow: 1.4, cover: 1.2, exposed: false },
  island: { slow: 1.5, cover: 1.2, exposed: true },
  underground: { slow: 1.5, cover: 1.3, exposed: false },
  desert: { slow: 1.6, cover: 1, exposed: true },
  sky: { slow: 1.6, cover: 1.3, exposed: true },
  snow: { slow: 1.8, cover: 1.1, exposed: true },
  swamp: { slow: 1.8, cover: 1.2, exposed: true },
  mountains: { slow: 2, cover: 1.35, exposed: true },
}
const ground = (terrain: string | null | undefined): Ground => GROUND[terrain ?? ''] ?? OPEN

/** How many times longer the road between two places is for the ground it crosses. */
export const roughness = (a: string | null | undefined, b: string | null | undefined): number => (ground(a).slow + ground(b).slow) / 2

export const coverOf = (terrain: string | null | undefined): number => ground(terrain).cover

/** Weather as it bites on this ground. */
export const biteOf = (terrain: string | null | undefined, severity: number): number => severity + (ground(terrain).exposed ? 1 : 0)

/** Whether the weather has closed the roads to a place. */
export const roadsClosed = (p: { weather: WeatherCondition; weatherSeverity: number; terrain?: string | null }): boolean =>
  isSevereWeather(p.weather, biteOf(p.terrain, p.weatherSeverity))
