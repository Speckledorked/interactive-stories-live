import { describe, it, expect } from 'vitest'
import { BODY_PARTS } from '@/lib/contract/bodyParts'
import { addInjury, injuryFrom, INJURIES, LOSSES, mendInjuries } from '../injuries'
import { conditionStatModifier, parseHarmState, canAct, type Condition } from '../harm'
import { conditionEffects, conditionEnds, conditionForNarrator } from '../conditionWords'
import { PCChangesSchema } from '@/lib/contract/schema'

const names = (cs: Condition[]) => cs.map((c) => c.name)

describe('injuries', () => {
  it('every one of them reaches the dice and leaves the character able to act', () => {
    for (const injury of [...Object.values(INJURIES), ...Object.values(LOSSES)]) {
      const c = { ...injury!, id: 'x' }
      expect(Object.keys(injury!.statModifiers!).some((stat) => conditionStatModifier([c], stat) < 0), injury!.name).toBe(true)
      expect(canAct(0, [c]), injury!.name).toBe(true)
    }
    expect(Object.keys(INJURIES).sort()).toEqual([...BODY_PARTS].sort())
  })

  it('hurting the same part again starts its mending over, losing it replaces it, and lost stays lost', () => {
    const weak = { ...injuryFrom('arm', false, 1), mendHours: 5 }
    const again = addInjury([weak], injuryFrom('arm', false, 9))
    expect(again).toHaveLength(1)
    expect(again[0].mendHours).toBe(INJURIES.arm.mendHours)
    const lost = addInjury(again, injuryFrom('arm', true, 10))
    expect(names(lost)).toEqual(['Lost Arm'])
    expect(names(addInjury(lost, injuryFrom('arm', false, 11)))).toEqual(['Lost Arm'])
    expect(names(addInjury(lost, injuryFrom('leg', false, 11)))).toEqual(['Lost Arm', 'Bad Leg'])
  })

  it('mends with time, except what time cannot give back', () => {
    const hurt = [injuryFrom('hand', false, 1), injuryFrom('eye', true, 1), { id: 'b', name: 'Bleeding', category: 'Physical', description: '' } as Condition]
    expect(mendInjuries(hurt, 24).conditions).toHaveLength(3)
    const later = mendInjuries(hurt, 24 * 400)
    expect(names(later.mended)).toEqual(['Shaky Hands'])
    expect(names(later.conditions)).toEqual(['Lost Eye', 'Bleeding'])
  })

  it('gives injuries saved before this their effect, once', () => {
    const old = { id: 'bad_leg_1735689600000', name: 'Bad Leg', category: 'Physical', description: 'x' }
    const [c] = parseHarmState({ conditions: [old] }).conditions
    expect(c).toMatchObject({ lasting: true, statModifiers: { hard: -1 } })
    const mending = { ...c, mendHours: 3 }
    expect(parseHarmState({ conditions: [mending] }).conditions[0].mendHours).toBe(3)
    const other = { id: 'condition_1735_ab', name: 'Soaked' }
    expect(parseHarmState({ conditions: [other] }).conditions[0]).toEqual(other)
  })

  it('a place the list does not have costs only the place', () => {
    const parsed = PCChangesSchema.parse({ character_name_or_id: 'Wren', changes: { harm_damage: 3, harm_to: 'tail', maimed: 'yes' } })
    expect(parsed.changes).toMatchObject({ harm_damage: 3 })
    expect(parsed.changes.harm_to).toBeUndefined()
  })
})

describe('a condition in words', () => {
  const labels = { hard: { label: 'Might' } }

  it('names the world\'s own attributes and never a number', () => {
    const leg = injuryFrom('leg', false, 1)
    expect(conditionEffects(leg, labels)).toEqual(['Harder: anything that calls for Might.'])
    expect(conditionEnds(leg)).toMatch(/^Mends with time/)
    expect(conditionEnds(injuryFrom('leg', true, 1))).toMatch(/^Time alone will not mend this/)
    for (const c of [leg, injuryFrom('skin', false, 1)]) {
      expect(`${conditionEffects(c, labels).join(' ')} ${conditionEnds(c)}`).not.toMatch(/\d/)
    }
  })

  it('says what holds somebody down, what hurts and what does nothing', () => {
    expect(conditionEffects({ name: 'Captured', mechanicalEffect: 'Cannot act until freed' }, null)).toEqual(['You cannot act.'])
    expect(conditionEffects({ name: 'Bleeding', harmPerScene: 1 }, null)[0]).toMatch(/goes on hurting/)
    expect(conditionEffects({ name: 'Soaked' }, null)[0]).toMatch(/does not make anything harder/)
  })

  it('tells the narrator an injury lasts and whether time mends it', () => {
    expect(conditionForNarrator(injuryFrom('hand', true, 1))).toContain('time will not mend it')
    expect(conditionForNarrator({ name: 'Soaked' })).toBe('Soaked')
  })
})
