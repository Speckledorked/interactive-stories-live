// Who a scene opens with, where that puts them, and who walks in later.
//
// A character is in one place at a time. When a scene opens, the storyteller
// says where (`splitPlace`) and everybody in it is standing there from then on,
// however far apart they were. Somebody who turns up once it is under way is
// given an entrance instead, and the turn itself reports where they end up.

import { prisma } from '@/lib/prisma'
import { played } from './present'
import { firstNamedIn, learnPlaces } from './placeKnowledge'
import { currentSimulationTurn } from '@/lib/game/tick/simulationClock'
import { simTurn } from './turnClock'
import { resolveOrCreateLocationId } from './worldUpdaters/locations'

const ACTIVE = ['AWAITING_ACTIONS', 'RESOLVING'] as const

/** Asked for at the end of every opening, and taken off again by `splitPlace`. */
export const PLACE_RULE =
  'Then, on a last line of its own, write PLACE: and the name of the one place where all of them are as it opens, exactly as WORLD STATE names it if it is listed there. Nobody sees that line.'

const PLACE_LINE = /(?:^|\n)[ \t*_>#-]*PLACE[ \t*_]*:[ \t*_]*([^\n]*?)[ \t*_.]*\s*$/i
const LONGEST_NAME = 80

/** Pure. The opening as players read it, and the place it was said to be. */
export function splitPlace(written: string): { text: string; place: string | null } {
  const found = PLACE_LINE.exec(written)
  const text = found ? written.slice(0, found.index).trim() : written.trim()
  // An opening that was nothing but the line is no opening; leave it alone.
  if (!found || !text) return { text: written.trim(), place: null }
  const place = found[1].replace(/^["'“‘]|["'”’]$/g, '').trim()
  return { text, place: place && place.length <= LONGEST_NAME ? place : null }
}

/** Characters in a scene still running, other than this one. */
export async function busyElsewhere(campaignId: string, exceptSceneId?: string): Promise<Set<string>> {
  const running = await prisma.scene.findMany({
    where: { campaignId, status: { in: [...ACTIVE] }, ...(exceptSceneId ? { id: { not: exceptSceneId } } : {}) },
    select: { participants: true },
  })
  return new Set((running ?? []).flatMap((s) => (s.participants as { characterIds?: string[] } | null)?.characterIds ?? []))
}

/** Who an open scene can begin with. Undefined when that is simply everybody. */
export async function freeToBegin(campaignId: string): Promise<string[] | undefined> {
  const busy = await busyElsewhere(campaignId)
  if (busy.size === 0) return undefined
  const all = await prisma.character.findMany({ where: { campaignId, isAlive: true, ...played(campaignId) }, orderBy: { id: 'asc' }, select: { id: true } })
  return all.map((c) => c.id).filter((id) => !busy.has(id))
}

/**
 * Put everybody the scene opens with where it opens. Without a place given,
 * only somebody who is nowhere yet is moved, to the first place the opening
 * names: guessing is better than nowhere, and worse than where they were.
 */
export async function standWhereItOpens(campaignId: string, cast: string[] | undefined, opening: { text: string; place: string | null }): Promise<void> {
  const inIt = { campaignId, isAlive: true, ...played(campaignId), ...(cast ? { id: { in: cast } } : {}) }
  const characters = await prisma.character.findMany({ where: inIt, orderBy: { id: 'asc' }, select: { id: true, locationId: true, currentLocation: true } })
  if (characters.length === 0) return

  const id = opening.place ? await resolveOrCreateLocationId(prisma, campaignId, opening.place, true) : null
  const named = id ? await prisma.location.findUnique({ where: { id }, select: { id: true, name: true } }) : null
  const nowhere = characters.filter((c) => !c.locationId && !c.currentLocation)
  const moving = named ? characters.filter((c) => c.locationId !== named.id) : nowhere
  if (moving.length === 0) return
  const here = named ?? firstNamedIn(opening.text, await prisma.location.findMany({ where: { campaignId, isDiscovered: true }, orderBy: { id: 'asc' }, select: { id: true, name: true } }))
  if (!here) return

  await prisma.character.updateMany({ where: { id: { in: moving.map((c) => c.id) } }, data: { currentLocation: here.name, locationId: here.id } })
  await learnPlaces(prisma, campaignId, simTurn(await currentSimulationTurn(campaignId)))
}

interface Arrival { name: string; from: string | null; how: 'new' | 'back' | 'elsewhere' }

const comingFrom = ({ name, from, how }: Arrival) =>
  `- ${name}: ${{ new: 'new to the story', back: 'back after some time away', elsewhere: 'was busy elsewhere until now' }[how]}${from ? `, last at ${from}` : ''}`

async function since(campaignId: string, opened: Date, characterIds?: string[]) {
  const people = await prisma.character.findMany({
    where: { campaignId, isAlive: true, ...played(campaignId), ...(characterIds ? { id: { in: characterIds } } : {}) },
    orderBy: { id: 'asc' },
    select: {
      id: true, name: true, createdAt: true, currentLocation: true,
      user: { select: { campaignMemberships: { where: { campaignId }, select: { joinedAt: true } } } },
      playerActions: { where: { status: 'resolved' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
    },
  })
  return people.map((p) => {
    const joined = p.user.campaignMemberships[0]?.joinedAt ?? p.createdAt
    const came = joined > p.createdAt ? joined : p.createdAt
    const lastActed = p.playerActions[0]?.createdAt ?? null
    return { ...p, came, lastActed, justCame: came > opened && !(lastActed && lastActed > came) }
  })
}

/** Those acting in this scene now who were not part of it when it opened. */
export async function arrivals(campaignId: string, scene: { id: string; createdAt: Date }, characterIds: string[]): Promise<Arrival[]> {
  if (characterIds.length === 0) return []
  const people = await since(campaignId, scene.createdAt, characterIds)
  const out: Arrival[] = []
  for (const p of people) {
    if (p.justCame) {
      out.push({ name: p.name, from: p.currentLocation, how: p.lastActed ? 'back' : 'new' })
      continue
    }
    // Everything they have done since it opened, they did in another scene.
    if (!p.lastActed || p.lastActed <= scene.createdAt) continue
    const here = await prisma.playerAction.count({ where: { sceneId: scene.id, characterId: p.id, status: 'resolved' } })
    if (here === 0) out.push({ name: p.name, from: p.currentLocation, how: 'elsewhere' })
  }
  return out
}

/** Those who came to the table after the last scene opened and have yet to act. */
export async function newToTheParty(campaignId: string, lastSceneOpened: Date, characterIds?: string[]): Promise<Arrival[]> {
  return (await since(campaignId, lastSceneOpened, characterIds)).filter((p) => p.justCame)
    .map((p) => ({ name: p.name, from: p.currentLocation, how: p.lastActed ? 'back' as const : 'new' as const }))
}

const STRANGERS = 'Somebody new is a stranger to the others unless their own background says otherwise.'

export const entranceGuidance = (who: Arrival[]): string => who.length === 0 ? '' : `## Walking into this scene
${who.map(comingFrom).join('\n')}
They were not here until now, so never write as if they had been. Before what they do plays out, bring each of them in within a sentence or two: how they come to be here, and why now, in a way that fits who they are and where they were. ${STRANGERS} If they were too far away to have walked in, have them already on the road here for a reason of their own. Say nothing of what they think or feel, give them no words, and set changes.location to where they now are.`

export const newcomerOpening = (who: Arrival[]): string => who.length === 0 ? '' : `

JOINING THE PARTY:
${who.map(comingFrom).join('\n')}
Give each of them an entrance in this opening: how they come to be here, in a way that fits who they are and where they were. ${STRANGERS}`
