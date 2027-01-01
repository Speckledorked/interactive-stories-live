// What is going on around somebody who is busy between scenes, so that war,
// law, weather and the people of the place have a say in how it goes.

import { prisma } from '@/lib/prisma'
import { loadPlacesForPrompt } from '@/lib/ai/placesForPrompt'
import { deriveSeason, type GeneratedCalendar } from '@/lib/game/calendar'
import { UNHEARD_DEATH, unmetNames } from '@/lib/game/deathNews'
import { mentionsName } from '@/lib/game/tick/questTick'
import { isSevereWeather } from '@/lib/game/tick/weatherTick'
import { simTurn } from '@/lib/game/turnClock'
import type { DowntimeRiskLevel } from './downtimeEventOutcome'

/** Turns something that happened here is still felt. */
const LATELY = 7
const MOST_PLACES = 200

export interface Surroundings {
  /** For the prompt, a line each. */
  lines: string[]
  /** Trouble here makes any undertaking riskier; a thriving, quiet place makes it safer. */
  strain: -1 | 0 | 1
}

const RISKS: DowntimeRiskLevel[] = ['low', 'medium', 'high']

/** Pure. How risky something is where it is being done. */
export function riskHere(risk: string | null | undefined, strain: number): DowntimeRiskLevel {
  const at = RISKS.indexOf(risk as DowntimeRiskLevel)
  return RISKS[Math.min(2, Math.max(0, (at === -1 ? 1 : at) + strain))]
}

/** Pure. */
export function strainOf(place: { conditionScore: number; isContested: boolean; stormy: boolean; fought: boolean }): -1 | 0 | 1 {
  if (place.isContested || place.fought || place.stormy || place.conditionScore < 50) return 1
  return place.conditionScore >= 80 ? -1 : 0
}

export async function surroundings(character: { id: string; name: string; campaignId: string; locationId: string | null }): Promise<Surroundings> {
  const { campaignId, locationId } = character
  if (!locationId) return { lines: [], strain: 0 }
  const [place, known, meta, unmet, people] = await Promise.all([
    prisma.location.findUnique({ where: { id: locationId }, include: { ownerFaction: { select: { name: true, isDiscovered: true, isActive: true } } } }),
    prisma.location.findMany({ where: { campaignId, isDiscovered: true, id: { not: locationId } }, orderBy: { id: 'asc' }, take: MOST_PLACES }),
    prisma.worldMeta.findUnique({
      where: { campaignId },
      select: { worldTurnHours: true, simulationTurn: true, totalElapsedGameHours: true, campaign: { select: { calendarConfig: true } } },
    }),
    unmetNames(campaignId),
    prisma.nPC.findMany({
      where: { campaignId, locationId, isAlive: true, isDiscovered: true },
      orderBy: [{ importance: 'desc' }, { id: 'asc' }], take: 8, select: { name: true, description: true },
    }),
  ])
  if (!place || !meta) return { lines: [], strain: 0 }
  const [told, events] = await Promise.all([
    loadPlacesForPrompt(campaignId, [place, ...known], [character], meta, simTurn(meta.simulationTurn)),
    prisma.worldEvent.findMany({
      where: {
        campaignId, turnNumber: { gt: meta.simulationTurn - LATELY }, significant: true, importance: { in: ['NORMAL', 'MAJOR'] },
        origin: { not: 'sceneResolution' }, field: { notIn: ['secretExposed', 'secretShared', 'leverageUsed'] },
        OR: [{ targetId: locationId }, { originLocationId: locationId }], NOT: UNHEARD_DEATH,
      },
      orderBy: [{ turnNumber: 'desc' }, { id: 'asc' }], take: 12, select: { type: true, reason: true },
    }),
  ])
  const stormy = isSevereWeather(place.weather, place.weatherSeverity)
  const owner = place.ownerFaction?.isDiscovered && place.ownerFaction.isActive ? place.ownerFaction.name : null
  const lately = [...new Set(events.map((e) => e.reason))].filter((r) => r && !unmet.some((name) => mentionsName(r, name))).slice(0, 4)
  return {
    strain: strainOf({ ...place, stormy, fought: events.some((e) => e.type === 'faction.battle') }),
    lines: [
      `Where they are: ${[place.name, told.ground.get(place.id), told.state.get(place.id)].filter(Boolean).join('; ')}`,
      owner ? `Held by ${owner}${place.isContested ? ', and being fought over' : ''}` : place.isContested ? 'Being fought over' : null,
      told.prices.get(place.id) ? `Goods and prices here: ${told.prices.get(place.id)}` : null,
      told.law.get(place.id) ? `The law here: ${told.law.get(place.id)}` : null,
      `It is ${deriveSeason(meta.totalElapsedGameHours, meta.campaign.calendarConfig as unknown as GeneratedCalendar | null)}, and the weather is ${place.weather.toLowerCase()}${stormy ? ', dangerously so' : ''}`,
      lately.length > 0 ? `Lately here: ${lately.join('. ')}` : null,
      people.length > 0 ? `People here they could run into: ${people.map((p) => `${p.name}${p.description ? ` (${p.description.slice(0, 100)})` : ''}`).join('; ')}` : null,
    ].filter((l): l is string => !!l),
  }
}
