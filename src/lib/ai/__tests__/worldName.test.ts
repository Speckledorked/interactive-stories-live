import { describe, it, expect } from 'vitest'
import { readWorldName } from '../worldName'

describe('readWorldName', () => {
  it('tells a world with no name from an answer that makes no sense', () => {
    expect(readWorldName({ world: ' Pallimustus ' })).toBe('Pallimustus')
    expect(readWorldName({ world: null })).toBe('')
    expect(readWorldName({ world: 'Weald', sure: false })).toBe('')
    for (const bad of [null, {}, { world: '' }, { world: 4 }]) expect(readWorldName(bad)).toBeNull()
  })
})
