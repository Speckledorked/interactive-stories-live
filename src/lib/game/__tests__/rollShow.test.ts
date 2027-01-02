import { describe, it, expect } from 'vitest'
import { showPersistedRoll } from '../rollShow'
import type { ActionMechanics } from '../resolution'

const receipt = (over: Partial<ActionMechanics> = {}): ActionMechanics => ({
  actionId: 'a1', characterId: 'c1', characterName: 'Kess', moveName: 'Act Under Fire',
  statKey: 'cool', statLabel: 'Cool', statMod: 1, capabilityName: 'Blade', capabilityMod: 1,
  factionName: null, standingMod: 0, npcName: null, relationshipMod: 0,
  weatherCondition: null, weatherMod: 0, isContestedLocation: false, contestedMod: 0,
  siteConditionMod: 0, lawBroken: null, lawMod: 0, harmPenalty: 0, conditionMod: 0,
  conditionStatMod: 0, signatureName: null, signatureMod: 0, reflectedMod: 0,
  debtCounterparty: null, debtMod: 0, zonePosition: 'near', engagement: 'melee', zoneMod: 0,
  corruptionSurgeBonus: 0, dice: [4, 5], total: 11, outcome: 'strongHit', outcomeText: 'ok',
  ...over,
})

describe('showPersistedRoll', () => {
  it('reads the faces, modifiers and band from the stored receipt', () => {
    const shown = showPersistedRoll({
      id: 'r1', rollType: 'move', dice: [1, 1], modifier: 0, total: 2, outcome: 'miss',
      receipt: receipt(), description: null,
    })
    expect(shown).toMatchObject({
      dice: [4, 5], total: 11, band: 'full', bandLabel: 'Full success', characterName: 'Kess',
    })
    expect(shown!.modifiers).toEqual([
      { label: 'Cool', value: 1 },
      { label: 'Blade', value: 1 },
    ])
  })

  it('falls back to the persisted columns when the receipt is missing', () => {
    expect(showPersistedRoll({
      id: 'r2', rollType: 'move', dice: [2, 3], modifier: 1, total: 6, outcome: 'miss',
      receipt: null, description: null, characterName: 'Mira',
    })).toMatchObject({ dice: [2, 3], total: 6, band: 'miss', modifiers: [{ label: 'modifier', value: 1 }] })
  })

  it('refuses a row whose dice are not a real 2d6', () => {
    expect(showPersistedRoll({
      id: 'r3', rollType: 'move', dice: [0, 9], modifier: 0, total: 9, outcome: 'weakHit',
      receipt: null, description: null,
    })).toBeNull()
  })

  it('shows a death save from its own receipt', () => {
    expect(showPersistedRoll({
      id: 'r4', rollType: 'death_save', dice: [6, 6], modifier: 0, total: 12, outcome: 'strongHit',
      receipt: { characterName: 'Kess', dice: [3, 4], help: 1, helpers: ['Mira'], total: 8, exchange: 2 },
      description: null,
    })).toMatchObject({
      kind: 'death_save', dice: [3, 4], total: 8, band: 'partial',
      modifiers: [{ label: 'help from Mira', value: 1 }],
    })
  })

  it('maps a weak hit to a partial success', () => {
    expect(showPersistedRoll({
      id: 'r5', rollType: 'move', dice: [3, 4], modifier: 0, total: 7, outcome: 'weakHit',
      receipt: receipt({ dice: [3, 4], total: 8, outcome: 'weakHit', capabilityMod: 0, capabilityName: null }),
      description: null,
    })!.bandLabel).toBe('Partial success')
  })
})
