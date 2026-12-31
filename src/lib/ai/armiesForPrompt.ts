// Where the armies of a war are, in words the storyteller can use.

import type { Prisma } from '@prisma/client'

const PLACE = { select: { name: true, isDiscovered: true } } as const

export const WAR_ARMIES_FOR_PROMPT = {
  orderBy: { faction: { name: 'asc' } },
  select: { turnArrived: true, faction: { select: { name: true, isDiscovered: true } }, location: PLACE, nextLocation: PLACE },
} satisfies Prisma.War$armiesArgs

type Marching = Prisma.ArmyGetPayload<typeof WAR_ARMIES_FOR_PROMPT>

/** Pure. Nothing here names a faction or a place the party has not found. */
export function describeArmies(armies: Marching[]): string[] {
  return armies.filter((a) => a.faction.isDiscovered).map(({ faction, turnArrived, location, nextLocation }) => {
    const host = `the army of ${faction.name}`
    if (turnArrived !== null) return location.isDiscovered ? `${host} is at ${location.name}, fighting` : `${host} is in the fighting`
    if (!location.isDiscovered) return `${host} is still on its way`
    if (nextLocation?.isDiscovered) return `${host} is on the road from ${location.name} to ${nextLocation.name}`
    return `${host} is ${nextLocation ? 'on the road out of' : 'at'} ${location.name}, still on its way to the fighting`
  })
}
