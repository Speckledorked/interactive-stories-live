// The deciders behind tickQuests. The handler itself runs against real
// Postgres in questTick.liveDb.test.ts.

import { describe, it, expect } from 'vitest'
import { decideQuestHeir, mentionsName, questConcernsWar, questGiverNote, type GiverFaction } from '../questTick'

const faction = (over: Partial<GiverFaction> = {}): GiverFaction => ({
  id: 'f1', name: 'Iron Court', isActive: true, isDiscovered: true,
  leaders: [{ id: 'n1', name: 'Vess', isDiscovered: true }],
  ...over,
})

describe('decideQuestHeir', () => {
  it('prefers a leader the party knows, then the faction itself', () => {
    expect(decideQuestHeir(faction())).toEqual({ kind: 'npc', id: 'n1', name: 'Vess' })
    expect(decideQuestHeir(faction({ leaders: [] }))).toEqual({ kind: 'faction', id: 'f1', name: 'Iron Court' })
  })

  it('never names somebody the party has not met', () => {
    expect(decideQuestHeir(faction({ leaders: [{ id: 'n2', name: 'Hidden Hand', isDiscovered: false }] })))
      .toEqual({ kind: 'faction', id: 'f1', name: 'Iron Court' })
    expect(decideQuestHeir(faction({ isDiscovered: false }))).toBeNull()
  })

  it('finds nobody without a living faction', () => {
    expect(decideQuestHeir(null)).toBeNull()
    expect(decideQuestHeir(faction({ isActive: false }))).toBeNull()
  })
})

describe('questGiverNote', () => {
  it('keeps the lost reward on record, on one line', () => {
    expect(questGiverNote({ name: 'Marek', kind: 'npc' }, null, '50 gold\nand a horse'))
      .toBe('Marek is dead, and the promised reward went too: 50 gold and a horse')
  })
})

describe('questConcernsWar', () => {
  const war = { name: 'The Salt War', attacker: 'Iron Court', defender: 'Ash' }
  const quest = (description: string) => ({ name: 'A job', description, objective: null })

  it('needs the war by name, or both sides', () => {
    expect(questConcernsWar(quest('Carry word through the salt war.'), war)).toBe(true)
    expect(questConcernsWar(quest('Iron Court and Ash both want the bridge.'), war)).toBe(true)
    expect(questConcernsWar(quest('Iron Court wants the bridge.'), war)).toBe(false)
  })

  it('matches whole names only', () => {
    expect(questConcernsWar(quest('Iron Court wants the Ashen crown.'), war)).toBe(false)
    expect(mentionsName('Seek the Order (Old).', 'Order (Old)')).toBe(true)
  })
})
