import { describe, expect, it } from 'vitest'
import { LAWS, LAW_KINDS, crimesHere, lawBinds, lawsOnTheGround } from '../laws'
import { ensureCaughtCosts } from '../standing'
import { computeMechanics, formatRollReceipt } from '../resolution'

describe('the law where somebody stands', () => {
  it('says what every law looks like on the ground', () => {
    for (const kind of LAW_KINDS) expect(lawsOnTheGround([kind])).toContain(LAWS[kind].here)
    expect(lawsOnTheGround([])).toBe('')
  })
  it('names crimes only where a law makes one', () => {
    expect(crimesHere(['OPEN_COUNCIL', 'OPEN_BORDERS', 'LIGHT_DUES'])).toBeNull()
    expect(crimesHere(['OPEN_COUNCIL', 'MARTIAL_LAW'])).toMatch(/^martial law \(drawing a weapon/)
  })
  it('does not bind whoever makes it, or somebody its keepers trust', () => {
    expect(lawBinds('me', null, 0)).toBe(true)
    expect(lawBinds('me', 'me', 0)).toBe(false)
    expect(lawBinds('me', 'you', 2)).toBe(false)
  })
})

describe('being caught', () => {
  const caught = [{ characterId: 'c1', characterName: 'Arden', lawOf: 'House Ash' }]
  it('costs standing when the scene did not say so', () => {
    const updates: any = { pc_changes: [{ character_name_or_id: 'arden', changes: { harm_damage: 1 } }] }
    ensureCaughtCosts(updates, caught)
    expect(updates.pc_changes).toHaveLength(1)
    expect(updates.pc_changes[0].changes).toMatchObject({ harm_damage: 1, standing_changes: [{ faction_name: 'House Ash', delta: -1 }] })
    const none: any = {}
    ensureCaughtCosts(none, caught)
    expect(none.pc_changes[0].character_name_or_id).toBe('c1')
  })
  it('leaves what the scene said of that faction alone', () => {
    const updates: any = { pc_changes: [{ character_name_or_id: 'c1', changes: { standing_changes: [{ faction_name: 'house ash', delta: 1, reason: 'talked round' }] } }] }
    ensureCaughtCosts(updates, caught)
    expect(updates.pc_changes[0].changes.standing_changes).toHaveLength(1)
  })
})

describe('breaking the law at the table', () => {
  const act = (breaks_law: boolean, lawOf?: string) => computeMechanics(
    { action_index: 0, move_name: 'Act Under Fire', stat_key: 'cool', capability_key: null, faction_name: null, breaks_law },
    { id: 'a' }, { id: 'c1', name: 'Arden', stats: { cool: 1 }, harm: 0, capabilities: [] } as any, () => 0.5, { lawOf }
  )!
  it('is harder with the law watching, and only then', () => {
    const free = act(false, 'House Ash')
    expect(act(true, 'House Ash')).toMatchObject({ lawBroken: 'House Ash', lawMod: -1, total: free.total - 1 })
    expect(act(true)).toMatchObject({ lawBroken: null, total: free.total })
    expect(formatRollReceipt(act(true, 'House Ash'))).not.toContain('House Ash')
  })
})
