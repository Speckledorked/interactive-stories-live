// src/lib/game/injuries.ts
// Injuries that outlast the wound: which one a blow leaves, what it does to
// the dice, and how long it takes to mend. An injury is an ordinary Condition
// marked `lasting`, so the dice, the narrator and the sheet all read the same one.

import { BODY_PARTS, type BodyPart } from '@/lib/contract/bodyParts'
import type { Condition } from './harm'

type Injury = Pick<Condition, 'name' | 'category' | 'description' | 'mechanicalEffect' | 'statModifiers' | 'mendHours'>

const days = (n: number) => n * 24

/** What each part is left with. No `mendHours`: time alone does not undo it. */
export const INJURIES: Record<BodyPart, Injury> = {
  head: { name: 'Ringing Head', category: 'Physical', description: 'A blow to the head that has not cleared.', mechanicalEffect: 'Slow to notice things and to put them together.', statModifiers: { sharp: -1 }, mendHours: days(14) },
  eye: { name: 'Clouded Eye', category: 'Physical', description: 'One eye sees only blur.', mechanicalEffect: 'Hard to judge distance or spot what is there.', statModifiers: { sharp: -1 }, mendHours: days(30) },
  arm: { name: 'Weak Arm', category: 'Physical', description: 'An arm that will not take weight.', mechanicalEffect: 'Hard to strike, lift or hold on.', statModifiers: { hard: -1 }, mendHours: days(30) },
  hand: { name: 'Shaky Hands', category: 'Physical', description: 'Hands that tremble since they were hurt.', mechanicalEffect: 'Hard to do anything that needs to be steady.', statModifiers: { cool: -1 }, mendHours: days(21) },
  leg: { name: 'Bad Leg', category: 'Physical', description: 'A limp from a bad wound.', mechanicalEffect: 'Hard to run, climb or hold ground.', statModifiers: { hard: -1 }, mendHours: days(45) },
  chest: { name: 'Weak Lung', category: 'Physical', description: 'Breath that runs short since the wound.', mechanicalEffect: 'Hard to keep up anything that takes effort.', statModifiers: { hard: -1 }, mendHours: days(30) },
  skin: { name: 'Scarred', category: 'Physical', description: 'Scars nobody can miss.', mechanicalEffect: 'Harder to charm people, easier to frighten them.', statModifiers: { hot: -1, hard: 1 } },
  mind: { name: 'Haunted', category: 'Emotional', description: 'What nearly happened keeps coming back.', mechanicalEffect: 'Hard to stay calm when it matters.', statModifiers: { cool: -1 }, mendHours: days(45) },
  body: { name: 'Chronic Pain', category: 'Physical', description: 'The wound closed, but the pain stayed.', mechanicalEffect: 'Hard to keep steady through it.', statModifiers: { cool: -1 }, mendHours: days(30) },
}

/** Parts that can be lost outright, and what being without one is like. */
export const LOSSES: Partial<Record<BodyPart, Injury>> = {
  eye: { name: 'Lost Eye', category: 'Physical', description: 'One eye is gone.', mechanicalEffect: 'Hard to judge distance or spot what is there.', statModifiers: { sharp: -1 } },
  arm: { name: 'Lost Arm', category: 'Physical', description: 'One arm is gone.', mechanicalEffect: 'Much harder to fight, lift or climb.', statModifiers: { hard: -2 } },
  hand: { name: 'Lost Hand', category: 'Physical', description: 'One hand is gone.', mechanicalEffect: 'Hard to fight, and hard to do fine work.', statModifiers: { hard: -1, cool: -1 } },
  leg: { name: 'Lost Leg', category: 'Physical', description: 'One leg is gone.', mechanicalEffect: 'Much harder to fight, run or climb.', statModifiers: { hard: -2 } },
}

/** The least a single blow must do before it can take a part off. */
export const MAIMING_HARM = 3

const isPart = (part: unknown): part is BodyPart => BODY_PARTS.includes(part as BodyPart)

/** The injury a blow leaves. A blow nobody placed leaves pain, which fits any of them. */
export function injuryFrom(part: unknown, lost: boolean, turn: number): Condition {
  const where = isPart(part) ? part : 'body'
  const injury = (lost && LOSSES[where]) || INJURIES[where]
  return { ...injury, id: `injury_${where}_${turn}`, lasting: true, appliedAt: turn }
}

const partOf = (c: Condition) => /^injury_([a-z]+)_/.exec(c.id ?? '')?.[1]
const isLoss = (c: Condition) => Object.values(LOSSES).some((l) => l?.name === c.name)

/** Put an injury on somebody. Hurting the same part again starts its mending
 *  over, losing it replaces what was wrong with it, and what is already lost
 *  stays lost. */
export function addInjury(conditions: Condition[], injury: Condition): Condition[] {
  const part = partOf(injury)
  if (!isLoss(injury) && conditions.some((c) => partOf(c) === part && isLoss(c))) return conditions
  return [...conditions.filter((c) => partOf(c) !== part), injury]
}

// Injuries saved before they had any effect, by the start of their id.
const OLD_INJURIES: Record<string, Injury> = {
  scarred: INJURIES.skin,
  bad_leg: INJURIES.leg,
  one_eye: LOSSES.eye!,
  chronic_pain: INJURIES.body,
  weak_lung: INJURIES.chest,
  shaky_hands: INJURIES.hand,
  ptsd: INJURIES.mind,
}

/** Give an injury saved the old way its effect and its mending. */
export function withInjuryEffect(c: Condition): Condition {
  if (!c || c.lasting || typeof c.id !== 'string') return c
  const old = OLD_INJURIES[/^([a-z_]+)_\d+$/.exec(c.id)?.[1] ?? '']
  return old ? { ...c, ...old, lasting: true } : c
}

/** In-game time passing over somebody's injuries. */
export function mendInjuries(conditions: Condition[], hours: number): { conditions: Condition[]; mended: Condition[] } {
  const mended: Condition[] = []
  const left = conditions.flatMap((c) => {
    if (!c.lasting || typeof c.mendHours !== 'number') return [c]
    const mendHours = c.mendHours - Math.max(0, hours)
    if (mendHours > 0) return [{ ...c, mendHours }]
    mended.push(c)
    return []
  })
  return { conditions: left, mended }
}
