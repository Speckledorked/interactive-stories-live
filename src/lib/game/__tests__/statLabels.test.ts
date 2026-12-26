// The fallback names players see when their campaign never generated its
// own — plus a guard that the engine's keys cannot reach the form again.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { DEFAULT_STAT_LABELS, STAT_KEYS, statLabelFor } from '../statLabels'

describe('default stat labels', () => {
  it('covers every stat', () => {
    for (const key of STAT_KEYS) {
      expect(DEFAULT_STAT_LABELS[key].label.length).toBeGreaterThan(0)
      expect(DEFAULT_STAT_LABELS[key].description.length).toBeGreaterThan(0)
    }
  })

  it('never uses the engine key as the player-facing name', () => {
    // The whole point: "Hard" and "Hot" are what the engine calls these
    // columns, not what a player should ever be shown.
    for (const key of STAT_KEYS) {
      expect(DEFAULT_STAT_LABELS[key].label.toLowerCase()).not.toBe(key)
    }
  })

  it('does not borrow the source system\'s glosses', () => {
    const all = Object.values(DEFAULT_STAT_LABELS)
      .map((l) => `${l.label} ${l.description}`)
      .join(' ')
      .toLowerCase()
    for (const phrase of [
      'aggressive and violent capability',
      'charm, manipulation, and social power',
      'keeping your head under pressure',
      'perception, wit, and intellect',
      'connection to the strange',
    ]) {
      expect(all).not.toContain(phrase)
    }
  })
})

describe('statLabelFor', () => {
  it('prefers the campaign\'s own name', () => {
    const result = statLabelFor('hard', { hard: { label: 'Grit', description: 'Bearing down' } })
    expect(result).toEqual({ label: 'Grit', description: 'Bearing down' })
  })

  it('falls back per field, not per stat', () => {
    // A half-generated payload would otherwise put a raw engine key on
    // screen beside its named siblings.
    const result = statLabelFor('hot', { hot: { label: 'Standing' } })
    expect(result.label).toBe('Standing')
    expect(result.description).toBe(DEFAULT_STAT_LABELS.hot.description)
  })

  it('ignores blank and whitespace-only overrides', () => {
    expect(statLabelFor('cool', { cool: { label: '   ' } }).label).toBe(
      DEFAULT_STAT_LABELS.cool.label
    )
  })

  it('handles a campaign with no labels at all', () => {
    // Seven of nine live campaigns were in this state, because stat-label
    // generation is an AI call and the API account had run out of credit.
    // The fallback is the common path, not the edge case.
    for (const absent of [null, undefined, {}]) {
      expect(statLabelFor('weird', absent).label).toBe(DEFAULT_STAT_LABELS.weird.label)
    }
  })
})

describe('the character creation form', () => {
  it('does not import the engine stat glosses', () => {
    // It used to render PBTA_STATS[key] as the description whenever a
    // campaign had no statLabels, which showed players the source
    // system's vocabulary verbatim. The existing spoiler guard only
    // scans tutorial content, so nothing caught it.
    const source = readFileSync(
      join(__dirname, '..', '..', '..', 'components', 'forms', 'EnhancedCreateCharacterForm.tsx'),
      'utf8'
    )
    expect(source).not.toContain('PBTA_STATS')
  })
})
