import { describe, expect, it } from 'vitest'
import { foldStats, gatherStats, governingStat, nameStats, shownStats, statsForPrompt } from '../statLabels'
import { validateStats } from '../advancement'

const four = {
  cool: { label: 'Recovery' }, hard: { label: 'Power' }, hot: { label: 'Spirit' },
  sharp: { label: 'Speed' }, weird: { label: 'Spirit', foldedInto: 'hot' as const },
}

describe('a world with four attributes', () => {
  it('shows four, and rolls both kinds of thing on the shared one', () => {
    expect(shownStats(four)).toEqual(['cool', 'hard', 'hot', 'sharp'])
    expect(governingStat('weird', four)).toBe('hot')
    expect(governingStat('sharp', four)).toBe('sharp')
    expect(statsForPrompt(four)).toContain('hot (called "Spirit" here: charm/manipulation; the strange/supernatural)')
    expect(statsForPrompt(four)).not.toContain('weird (')
  })
  it('names a character\'s stats and never the engine\'s keys', () => {
    expect(nameStats({ cool: 1, hot: 1, weird: 1 }, four)).toEqual({ Recovery: 1, Spirit: 2 })
    expect(nameStats({ hot: 1 }, null)).toEqual({ Presence: 1 })
  })
  it('moves points over without making or losing any, and stays legal', () => {
    for (const stats of [{ cool: 1, hard: 0, hot: 1, sharp: -1, weird: 1 }, { cool: 0, hard: -1, hot: 1, sharp: 0, weird: 2 }, { cool: 2, hard: 1, hot: -1, sharp: 1, weird: -1 }]) {
      const folded = foldStats(stats, four, true)
      expect(Object.keys(folded)).toEqual(['cool', 'hard', 'hot', 'sharp'])
      expect(validateStats(folded)).toEqual({ valid: true })
    }
    const grown = foldStats({ cool: 0, hard: 0, hot: 3, sharp: 0, weird: 2 }, four)
    expect(Math.max(...Object.values(grown))).toBe(3)
    expect(Object.values(grown).reduce((a, b) => a + b)).toBe(5)
  })
})

it('leaves a world with five as it is', () => {
  const stats = { cool: 2, hard: -1, hot: 0, sharp: 1, weird: 0 }
  expect(foldStats(stats, null, true)).toEqual(stats)
  expect(shownStats(null)).toHaveLength(5)
  expect(gatherStats({ cool: 1, nonsense: 4 }, null)).toEqual({ cool: 1 })
})
