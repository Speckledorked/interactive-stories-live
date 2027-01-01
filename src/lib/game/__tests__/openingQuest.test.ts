import { describe, it, expect } from 'vitest'
import { openingGuidance, readDraft } from '../openingQuest'

const good = {
  name: 'The Missing Lamp', giver: 'mara voss', description: 'The ferry lamp is gone. Mara wants it back.', objective: 'Bring the lamp back',
  teaches: ['Magic needs fuel, when the lamp is lit', 'The guild owns the river', 'People fear the far bank', 'A fourth'],
}

describe('readDraft', () => {
  it('takes a whole quest, with the giver named the way the world names them', () => {
    const draft = readDraft(good, ['Oswin', 'Mara Voss'])
    expect(draft).toMatchObject({ name: 'The Missing Lamp', giver: 'Mara Voss' })
    expect(draft!.teaches).toHaveLength(3)
  })
  it('refuses a giver who is not there, unless nobody is', () => {
    expect(readDraft(good, ['Oswin'])).toBeNull()
    expect(readDraft(good, [])!.giver).toBe('mara voss')
  })
  it('refuses anything less than a whole quest', () => {
    for (const missing of ['name', 'giver', 'description', 'objective', 'teaches']) {
      expect(readDraft({ ...good, [missing]: undefined }, ['Mara Voss']), missing).toBeNull()
    }
    expect(readDraft(null, [])).toBeNull()
    expect(readDraft('text', [])).toBeNull()
  })
})

describe('openingGuidance', () => {
  it('says what the quest is there to show', () => {
    const text = openingGuidance({ name: 'The Missing Lamp', status: 'ACTIVE', teaches: ['The guild owns the river'] })
    expect(text).toContain('The Missing Lamp')
    expect(text).toContain('- The guild owns the river')
  })
})
