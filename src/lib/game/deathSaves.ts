// src/lib/game/deathSaves.ts
//
// Whether somebody who is critically dying lives through this turn. The engine
// rolls it before the narrator writes, the narrator tells what it came to, and
// the save applies it. Nobody else decides it.
//
// Rolled once a turn for each of them, and kept like any other roll, so a turn
// that has to be told again keeps the same answer (#637).

import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ActionMechanics } from './resolution'
import { CRITICALLY_DYING_CONDITION_NAME, makeDeathSave, parseHarmState } from './harm'
import { played } from './present'
import { busyElsewhere } from './sceneOpening'
import { rollD6, type Rng } from './rng'

const ROLL_TYPE = 'death_save'

export interface DyingCharacter {
  id: string
  name: string
  userId: string
  /** How close to death they already are (HarmState.deathSaves). */
  deathSaves: number
}

/** Somebody tending to a dying character this turn. */
export interface Tending {
  patientId: string
  helper: string
  /** How their own roll went. Null when nothing stood in their way. */
  outcome: ActionMechanics['outcome'] | null
}

export interface DeathSave {
  characterId: string
  characterName: string
  exchange: number
  dice: [number, number]
  help: number
  helpers: string[]
  total: number
  /** Where it leaves them. */
  result: 'steadied' | 'holding' | 'slipping' | 'dead'
  /** HarmState.deathSaves from here on. */
  deathSaves: number
}

const HELP = { strongHit: 3, weakHit: 2, miss: 0 } as const
const MOST_HELP = 4

export const isCriticallyDying = (c: { harm: number | null; conditions: unknown }): boolean =>
  (c.harm ?? 0) >= 6 && parseHarmState(c.conditions).conditions.some((x) => x.name === CRITICALLY_DYING_CONDITION_NAME)

/** Pure. */
export function rollDeathSave(who: DyingCharacter, tending: Tending[], exchange: number, rng: Rng): DeathSave {
  const helping = tending.filter((t) => t.patientId === who.id)
  const help = Math.min(MOST_HELP, helping.reduce((sum, t) => sum + (t.outcome ? HELP[t.outcome] : HELP.weakHit), 0))
  const dice: [number, number] = [rollD6(rng), rollD6(rng)]
  const total = dice[0] + dice[1] + help
  const save = total >= 10 ? { status: 'stable' as const, newDeathSaves: 0 } : makeDeathSave(who.deathSaves, total >= 7)
  return {
    characterId: who.id,
    characterName: who.name,
    exchange,
    dice,
    help,
    helpers: [...new Set(helping.filter((t) => t.outcome !== 'miss').map((t) => t.helper))],
    total,
    result: save.status === 'stable' ? 'steadied' : save.status === 'dead' ? 'dead' : total >= 7 ? 'holding' : 'slipping',
    deathSaves: save.newDeathSaves,
  }
}

/** Who is dying in this scene. Without a cast, that is everybody not in another one. */
export async function dyingHere(campaignId: string, sceneId: string, cast: string[] | null): Promise<DyingCharacter[]> {
  const down = await prisma.character.findMany({
    where: { campaignId, isAlive: true, harm: { gte: 6 }, ...(cast ? { id: { in: cast } } : played(campaignId)) },
    select: { id: true, name: true, userId: true, harm: true, conditions: true },
    orderBy: { id: 'asc' },
  })
  const dying = down.filter(isCriticallyDying)
  if (dying.length === 0) return []
  const busy = cast ? new Set<string>() : await busyElsewhere(campaignId, sceneId)
  return dying
    .filter((c) => !busy.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, userId: c.userId, deathSaves: parseHarmState(c.conditions).deathSaves }))
}

/** Rolls for each of them, or finds what this turn already rolled. */
export async function rollDeathSaves(
  campaignId: string,
  sceneId: string,
  exchange: number,
  dying: DyingCharacter[],
  tending: Tending[],
  rng: Rng = Math.random
): Promise<DeathSave[]> {
  const saves: DeathSave[] = []
  for (const who of dying) {
    const kept = async () => (await prisma.diceRoll.findMany({
      where: { sceneId, characterId: who.id, rollType: ROLL_TYPE },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { receipt: true },
    })).map((r) => r.receipt as unknown as DeathSave | null).find((r) => r?.exchange === exchange)

    const already = await kept()
    if (already) {
      saves.push(already)
      continue
    }
    const save = rollDeathSave(who, tending, exchange, rng)
    await prisma.diceRoll.create({
      data: {
        campaignId,
        sceneId,
        characterId: who.id,
        userId: who.userId,
        rollType: ROLL_TYPE,
        dice: save.dice,
        modifier: save.help,
        total: save.total,
        outcome: save.total >= 10 ? 'strongHit' : save.total >= 7 ? 'weakHit' : 'miss',
        description: `Between life and death${save.helpers.length > 0 ? `, helped by ${save.helpers.join(', ')}` : ''}`,
        receipt: save as unknown as Prisma.InputJsonObject,
      },
    })
    // Two attempts at the same turn can both get this far. The first one made counts.
    saves.push((await kept()) ?? save)
  }
  return saves
}

const TOLD: Record<DeathSave['result'], string> = {
  steadied: 'is pulled back. They will live, but they are badly hurt, out of the fight, and cannot act yet.',
  holding: 'is still dying, and holds on through this exchange. They are not safe.',
  slipping: 'slips closer to death, and is still alive when this exchange ends.',
  dead: 'dies in this exchange. Give it the weight it deserves.',
}

/** For the storyteller. */
export const describeDeathSave = (s: DeathSave): string =>
  `${s.characterName} ${TOLD[s.result]}${s.helpers.length > 0 ? ` ${s.helpers.join(' and ')} tried to save them: show it ${s.result === 'dead' || s.result === 'slipping' ? 'falling short' : 'making the difference'}.` : ''}`

const CAME_TO: Record<DeathSave['result'], string> = { steadied: 'out of danger', holding: 'holding on', slipping: 'slipping away', dead: 'gone' }

/** What changed on the sheet, and why. */
export const deathSaveNote = (s: DeathSave): string => `${s.characterName}, badly hurt, was ${CAME_TO[s.result]}`

/** For the record of rolls, next to formatRollReceipt. */
export const formatDeathSave = (s: DeathSave): string =>
  `Between life and death: 2d6 (${s.dice[0]}+${s.dice[1]})${s.help ? ` +${s.help} help from ${s.helpers.join(', ')}` : ''} = ${s.total} — ${CAME_TO[s.result]}`
