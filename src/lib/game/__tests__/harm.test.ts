// src/lib/game/__tests__/harm.test.ts
// applyHarm/healHarm are the two harm.ts functions the item-scope
// follow-up now shares between PCs and NPCs (see stateUpdater.ts's
// npc_changes.harm_damage handling and inventory_changes' consumable
// 'heal' effect) — worth a baseline unit test now that a second caller
// depends on their exact threshold behavior.

import { describe, it, expect } from 'vitest'
import {
  parseHarmTheme,
  harmThemeFor,
  harmStatusLabel,
  DEFAULT_HARM_THEME,
  applyHarm, healHarm, canAct, Condition, appendConditionHistory, MAX_CONDITION_HISTORY,
  makeDeathSave, performRecoveryRoll, PERMANENT_INJURIES,
} from '../harm'
import { CONSUMED_CONDITION_NAME } from '../corruption'

describe('applyHarm', () => {
  it('adds damage minus armor reduction, floored at 0', () => {
    const result = applyHarm(0, 3, 1)
    expect(result.newHarm).toBe(2)
  })

  it('never lets armor reduction produce negative actual damage', () => {
    const result = applyHarm(0, 1, 5)
    expect(result.newHarm).toBe(0)
  })

  it('caps new harm at 6 regardless of overkill damage', () => {
    const result = applyHarm(5, 10, 0)
    expect(result.newHarm).toBe(6)
  })

  it('crossing into 4+ reports becoming Impaired', () => {
    const result = applyHarm(3, 1, 0)
    expect(result.newHarm).toBe(4)
    expect(result.message).toContain('Impaired')
  })

  it('reaching exactly 6 reports Taken Out and an auto condition', () => {
    const result = applyHarm(4, 2, 0)
    expect(result.newHarm).toBe(6)
    expect(result.message).toContain('Taken Out')
    expect(result.autoConditions).toHaveLength(1)
    expect(result.autoConditions[0].name).toBe('Taken Out')
  })

  it('produces no auto conditions below 6', () => {
    const result = applyHarm(0, 3, 0)
    expect(result.autoConditions).toHaveLength(0)
  })
})

describe('healHarm', () => {
  it('subtracts healing, floored at 0', () => {
    expect(healHarm(2, 5).newHarm).toBe(0)
  })

  it('reports leaving Taken Out when healing drops below 6', () => {
    const result = healHarm(6, 1)
    expect(result.newHarm).toBe(5)
    expect(result.message).toContain('no longer Taken Out')
  })

  it('reports leaving Impaired when healing drops to 3 or below', () => {
    const result = healHarm(4, 1)
    expect(result.newHarm).toBe(3)
    expect(result.message).toContain('no longer Impaired')
  })

  it('does not report a threshold crossing that did not happen', () => {
    const result = healHarm(6, 0)
    expect(result.newHarm).toBe(6)
    expect(result.message).not.toContain('no longer')
  })
})

describe('canAct', () => {
  it('allows action at harm below 6 with no conditions', () => {
    expect(canAct(0, [])).toBe(true)
    expect(canAct(5, [])).toBe(true)
  })

  it('forbids action at harm 6 (Taken Out)', () => {
    expect(canAct(6, [])).toBe(false)
  })

  it('forbids action under a "cannot act" condition even at low harm', () => {
    const stabilized: Condition = {
      id: 'stabilized_1',
      name: 'Stabilized',
      category: 'Physical',
      description: 'No longer dying, but still critically injured',
      mechanicalEffect: 'Cannot act until harm reduced below 6',
    }
    expect(canAct(6, [stabilized])).toBe(false)
  })

  it('allows action under conditions with a merely mechanical penalty', () => {
    const stunned: Condition = {
      id: 'stunned_1',
      name: 'Stunned',
      category: 'Physical',
      description: 'Dazed and disoriented.',
      mechanicalEffect: '-1 to all rolls until end of scene',
      rollModifier: -1,
    }
    expect(canAct(0, [stunned])).toBe(true)
  })

  // #290: corruption's terminal Consumed condition set a mechanicalEffect
  // string that matched neither "cannot act" nor "cannot take actions" —
  // the ONLY existing enforcement path — so a fully-corrupted character
  // mechanically played completely normally despite being "slipping
  // beyond the player's control" per the condition's own description.
  it('forbids action under the Consumed condition even at low harm', () => {
    const consumed: Condition = {
      id: 'consumed_1',
      name: CONSUMED_CONDITION_NAME,
      category: 'Special',
      description: "Corruption has taken all there was to take. This character is slipping beyond the player's control.",
      mechanicalEffect: 'The final stage of corruption — irreversible',
    }
    expect(canAct(0, [consumed])).toBe(false)
  })
})

describe('appendConditionHistory (#173/BUG-012)', () => {
  const restrained: Condition = {
    id: 'restrained_1',
    name: 'Restrained',
    category: 'Physical',
    description: 'Bound and unable to move freely.',
    appliedAt: 3,
  }

  it('records the event even after the condition is no longer current state', () => {
    const history = appendConditionHistory([], restrained, 7)
    expect(history).toEqual([{ name: 'Restrained', category: 'Physical', appliedAt: 3, resolvedAt: 7 }])
  })

  it('appends to existing history rather than replacing it', () => {
    const first = appendConditionHistory([], restrained, 7)
    const second = appendConditionHistory(first, { ...restrained, id: 'soaked_1', name: 'Soaking Wet', appliedAt: 8 }, 9)
    expect(second).toHaveLength(2)
    expect(second[0].name).toBe('Restrained')
    expect(second[1].name).toBe('Soaking Wet')
  })

  it('is bounded, dropping the oldest entries', () => {
    let history: ReturnType<typeof appendConditionHistory> = []
    for (let turn = 1; turn <= MAX_CONDITION_HISTORY + 5; turn++) {
      history = appendConditionHistory(history, { ...restrained, appliedAt: turn }, turn + 1)
    }
    expect(history).toHaveLength(MAX_CONDITION_HISTORY)
    expect(history[history.length - 1].resolvedAt).toBe(MAX_CONDITION_HISTORY + 6)
    expect(history[0].resolvedAt).toBe(7)
  })
})

// #245 (adversarial audit): makeDeathSave and performRecoveryRoll — the
// riskiest transitions in the character harm/death state machine — used
// to have no dedicated unit test file, only indirect coverage via
// worldUpdaters/__tests__/characters.test.ts integration assertions. That
// meant a regression in either function's own branch logic could only be
// caught by an integration test asserting an unrelated end-to-end value,
// not pinpointed to the function that actually broke.

describe('makeDeathSave', () => {
  it('a success at 1 remaining save stabilizes the character', () => {
    const result = makeDeathSave(1, true)
    expect(result).toEqual({
      newDeathSaves: 0,
      status: 'stable',
      message: 'Death save succeeded! Character stabilizes.',
    })
  })

  it('a success with saves still remaining stays dying, one save closer to stable', () => {
    const result = makeDeathSave(2, true)
    expect(result.newDeathSaves).toBe(1)
    expect(result.status).toBe('dying')
  })

  it('never lets a success push the count below zero', () => {
    const result = makeDeathSave(0, true)
    expect(result.newDeathSaves).toBe(0)
    expect(result.status).toBe('stable')
  })

  it('a failure short of the death threshold stays dying', () => {
    const result = makeDeathSave(1, false)
    expect(result.newDeathSaves).toBe(2)
    expect(result.status).toBe('dying')
  })

  it('the third failure kills the character', () => {
    const result = makeDeathSave(2, false)
    expect(result).toEqual({
      newDeathSaves: 3,
      status: 'dead',
      message: 'Death save failed. Character dies.',
    })
  })

  it('a failure starting already at the threshold stays dead, not a throw or a higher count', () => {
    const result = makeDeathSave(3, false)
    expect(result.status).toBe('dead')
    expect(result.newDeathSaves).toBe(4)
  })
})

describe('performRecoveryRoll', () => {
  const rngAlways = (value: number) => () => value

  it('10+ stabilizes with no lasting effect, harm reduced to 4', () => {
    const result = performRecoveryRoll(10, 'fell from the ramparts', 5)
    expect(result).toEqual({
      outcome: 'stabilized',
      message: 'You pull through remarkably well. Reduce harm to 4.',
      newHarm: 4,
    })
  })

  it('a much higher roll still lands in the same 10+ band', () => {
    const result = performRecoveryRoll(15, 'fell from the ramparts', 5)
    expect(result.outcome).toBe('stabilized')
    expect(result.newHarm).toBe(4)
  })

  it('7-9 stabilizes with a permanent injury, harm reduced to 5', () => {
    const result = performRecoveryRoll(8, 'gored by the beast', 5, rngAlways(0))
    expect(result.outcome).toBe('permanent_injury')
    expect(result.newHarm).toBe(5)
    expect(result.permanentInjury).toBeDefined()
    expect(result.permanentInjury!.circumstances).toBe('gored by the beast')
    expect(result.permanentInjury!.acquiredAt).toBe(5)
  })

  it('the injectable RNG genuinely selects which permanent injury is picked', () => {
    const injuryKeys = Object.keys(PERMANENT_INJURIES)
    const first = performRecoveryRoll(7, 'x', 1, rngAlways(0))
    const last = performRecoveryRoll(7, 'x', 1, rngAlways(0.999))
    expect(first.permanentInjury!.name).toBe(PERMANENT_INJURIES[injuryKeys[0] as keyof typeof PERMANENT_INJURIES].name)
    expect(last.permanentInjury!.name).toBe(
      PERMANENT_INJURIES[injuryKeys[injuryKeys.length - 1] as keyof typeof PERMANENT_INJURIES].name
    )
    expect(first.permanentInjury!.name).not.toBe(last.permanentInjury!.name)
  })

  it('defaults to Math.random when no rng is injected, still returning a valid injury', () => {
    const result = performRecoveryRoll(7, 'x', 1)
    const injuryKeys = Object.keys(PERMANENT_INJURIES)
    const validNames = injuryKeys.map((k) => PERMANENT_INJURIES[k as keyof typeof PERMANENT_INJURIES].name)
    expect(validNames).toContain(result.permanentInjury!.name)
  })

  it('4-6 results in capture, harm reduced to 6', () => {
    const result = performRecoveryRoll(5, 'overwhelmed by the mob', 3)
    expect(result).toEqual({
      outcome: 'captured',
      message: 'You fall unconscious. What happens next is up to your enemies...',
      newHarm: 6,
    })
  })

  it('1-3 leaves the character dying, one more chance needed', () => {
    const result = performRecoveryRoll(2, 'left for dead', 3)
    expect(result).toEqual({
      outcome: 'dead',
      message: 'You are dying. Someone must intervene immediately or you will die.',
      newHarm: 6,
    })
  })

  it('a non-positive roll still lands in the 1-3 band rather than throwing', () => {
    const result = performRecoveryRoll(-4, 'left for dead', 3)
    expect(result.outcome).toBe('dead')
  })

  it('exact band boundaries: 9 is still an injury, not stabilized; 6 is still captured, not an injury; 3 is still dying, not captured', () => {
    expect(performRecoveryRoll(9, 'x', 1, rngAlways(0)).outcome).toBe('permanent_injury')
    expect(performRecoveryRoll(6, 'x', 1).outcome).toBe('captured')
    expect(performRecoveryRoll(3, 'x', 1).outcome).toBe('dead')
  })
})

describe('harm track naming', () => {
  const FULL = {
    name: 'Condition',
    description: 'What the work has cost you so far.',
    states: { fine: 'Whole', impaired: 'Failing', takenOut: 'Spent' },
  }

  it('uses the campaign name when one is set', () => {
    expect(harmThemeFor(FULL).name).toBe('Condition')
    expect(harmStatusLabel('Taken Out', harmThemeFor(FULL))).toBe('Spent')
  })

  it('falls back to the built-in wording rather than losing the track', () => {
    // Unlike corruptionTheme, a null here is NOT "this world has no such
    // concept" — every world has harm. It means "this world never named
    // it", so the built-in wording stands in.
    for (const missing of [null, undefined, {}, 'nonsense']) {
      expect(harmThemeFor(missing)).toEqual(DEFAULT_HARM_THEME)
    }
  })

  it('treats a half-filled theme as no theme', () => {
    // The #404 lesson, applied before it can happen again: a theme that
    // answers "is this set?" with yes but renders nothing produces a track
    // named one thing in one place and another elsewhere.
    expect(parseHarmTheme({ name: 'Condition' })).toBeNull()
    expect(parseHarmTheme({ ...FULL, states: { fine: 'Whole' } })).toBeNull()
    expect(parseHarmTheme({ ...FULL, description: '' })).toBeNull()
    expect(parseHarmTheme(FULL)).not.toBeNull()
  })
})
