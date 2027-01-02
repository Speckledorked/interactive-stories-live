// src/lib/game/conditionWords.ts
// What a condition does to somebody and what would end it, in words. Read from
// the fields the dice use, so the sheet cannot promise something else.

import { canAct, isDeathsDoor, type Condition } from './harm'
import { CONSUMED_CONDITION_NAME } from './corruption'
import { gatherStats, statLabelFor, type StatKey } from './statLabels'

/** What is saved can be missing fields. */
export type ShownCondition = Partial<Condition> & { name: string }

const list = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/** What it does, one sentence each. */
export function conditionEffects(c: ShownCondition, statLabels: unknown): string[] {
  const out: string[] = []
  if (!canAct(0, [c as Condition])) out.push('You cannot act.')
  const roll = Number(c.rollModifier) || 0
  if (roll < 0) out.push(roll < -1 ? 'Everything you try is much harder.' : 'Everything you try is harder.')
  const mods = Object.entries(gatherStats(c.statModifiers, statLabels))
  const named = (wanted: (v: number) => boolean) =>
    list(mods.filter(([, v]) => wanted(v)).map(([k]) => statLabelFor(k as StatKey, statLabels as Parameters<typeof statLabelFor>[1]).label))
  const harder = named((v) => v < 0)
  const easier = named((v) => v > 0)
  if (harder) out.push(`Harder: anything that calls for ${harder}.`)
  if (easier) out.push(`Easier: anything that calls for ${easier}.`)
  if ((Number(c.harmPerScene) || 0) > 0) out.push('It goes on hurting you, and your other wounds cannot mend.')
  return out.length > 0 ? out : ['It does not make anything harder by itself, but the story takes it into account.']
}

/** One line of it for the narrator, who has to play it. */
export function conditionForNarrator(c: ShownCondition): string {
  const notes = [
    c.description,
    c.mechanicalEffect,
    c.lasting && (typeof c.mendHours === 'number' ? 'Lasting injury, mending with time.' : 'Lasting injury, time will not mend it.'),
  ].filter(Boolean)
  return notes.length > 0 ? `${c.name} (${notes.join(' ')})` : c.name
}

/** What would end it. */
export function conditionEnds(c: ShownCondition): string {
  if (c.lasting) {
    if (typeof c.mendHours !== 'number') return 'Time alone will not mend this. Something in the world might.'
    const days = c.mendHours / 24
    return `Mends with time: ${days <= 3 ? 'nearly there' : days <= 10 ? 'some days yet' : days <= 30 ? 'some weeks yet' : 'a month or more yet'}. Good healing could be quicker.`
  }
  if (c.name === CONSUMED_CONDITION_NAME) return 'Nothing is known to undo this.'
  if (c.name === 'Captured') return 'Ends when you get free.'
  if (c.name === 'Deceased' || c.name === 'Fallen') return ''
  if (isDeathsDoor(c.name) || c.name === 'Taken Out') return 'Ends when you pull through and begin to heal.'
  if ((Number(c.harmPerScene) || 0) > 0) return 'Ends when somebody treats it.'
  if (c.category === 'Emotional') return 'Ends when something in the story settles it.'
  if (c.category === 'Special') return 'Ends when whatever caused it is dealt with.'
  return 'Ends when it is treated, or when what caused it is gone.'
}
