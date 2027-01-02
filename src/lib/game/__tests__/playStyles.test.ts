import { describe, it, expect } from 'vitest'
import { computeMechanics, parseClassifications } from '../resolution'
import { PLAY_STYLES, PLAY_STYLE_LIST, isViolent, outcomeForStyle, playStyleFor } from '../playStyles'

/** Share of all 36 rolls, at the given bonus, landing in each band. */
function odds(style: keyof typeof PLAY_STYLES, bonus: number, violent = false) {
  const count = { strongHit: 0, weakHit: 0, miss: 0 }
  for (let a = 1; a <= 6; a++) {
    for (let b = 1; b <= 6; b++) count[outcomeForStyle(PLAY_STYLES[style], a + b + bonus, violent)]++
  }
  return count
}

describe('play style odds', () => {
  it('keeps the original odds for Balanced', () => {
    expect(odds('standard', 1)).toEqual({ strongHit: 10, weakHit: 16, miss: 10 })
  })

  it('makes Grim victories cost more without making failure likelier', () => {
    expect(odds('grim', 1)).toEqual({ strongHit: 6, weakHit: 20, miss: 10 })
  })

  it('makes Heroic characters succeed more', () => {
    expect(odds('heroic', 1)).toEqual({ strongHit: 15, weakHit: 15, miss: 6 })
  })

  it('never lets violence succeed cleanly in Intrigue, and leaves the rest alone', () => {
    expect(odds('intrigue', 1, true)).toEqual({ strongHit: 0, weakHit: 26, miss: 10 })
    expect(odds('intrigue', 1)).toEqual(odds('standard', 1))
  })
})

describe('playStyleFor', () => {
  it('plays anything unknown as Balanced', () => {
    for (const value of [null, undefined, 'nightmare', 'toString', 7]) {
      expect(playStyleFor(value).key).toBe('standard')
    }
  })

  it('gives every style a distinct key, label and set of moves', () => {
    expect(new Set(PLAY_STYLE_LIST.map((s) => s.label)).size).toBe(PLAY_STYLE_LIST.length)
    for (const style of PLAY_STYLE_LIST) {
      expect(new Set(style.moves.map((m) => m.key)).size).toBe(style.moves.length)
    }
  })
})

describe('isViolent', () => {
  it('counts force, not threats or help', () => {
    expect(isViolent('act_under_fire', 'melee')).toBe(true)
    expect(isViolent('go_aggro', null)).toBe(true)
    expect(isViolent('go_aggro', 'social')).toBe(false)
    expect(isViolent('help_or_interfere', 'melee')).toBe(false)
    expect(isViolent('expose_a_secret', 'social')).toBe(false)
  })
})

describe('in a resolved action', () => {
  const character = {
    id: 'c1', name: 'Mira', harm: 0, stats: { hard: 0, hot: 0, sharp: 0 }, capabilities: [],
    corruption: 0, pendingBargainOffer: null,
  } as any
  const classify = (move_name: string, engagement: any, stat_key = 'hard') =>
    ({ action_index: 0, move_name, stat_key, capability_key: null, faction_name: null, engagement }) as any
  const both = (face: number) => () => (face - 1) / 6 + 0.01
  const roll = (style: any, face: number, c = classify('Go Aggro', 'melee')) =>
    computeMechanics(c, { id: 'a1' }, { ...character, currentZone: 'close', zoneMetadata: { sceneId: 's' } }, both(face), {
      playStyle: style, sceneId: 's',
    })!

  it('tells the narrator a failed Grim fight hurts', () => {
    expect(roll(PLAY_STYLES.grim, 1).outcomeText).toContain('and seriously')
    expect(roll(PLAY_STYLES.grim, 1).harm!.most).toBeGreaterThan(roll(PLAY_STYLES.standard, 1).harm!.most)
    expect(roll(PLAY_STYLES.standard, 1).outcomeText).not.toContain('harm_damage')
    expect(roll(PLAY_STYLES.grim, 1, classify('Read a Situation', null, 'sharp')).outcomeText).not.toContain('harm_damage')
  })

  it('describes the cost, not the clean win, when Intrigue holds violence back', () => {
    const rolled = roll(PLAY_STYLES.intrigue, 6)
    expect(rolled.outcome).toBe('weakHit')
    expect(rolled.outcomeText).toBe(PLAY_STYLES.intrigue.moves.find((m) => m.key === 'go_aggro')!.outcomes.weakHit)
  })

  it('offers the Intrigue moves only in Intrigue', () => {
    const raw = { classifications: [{ ...classify('Expose a Secret', 'social', 'sharp'), npc_name: null }] }
    expect(parseClassifications(raw, 1, { playStyle: PLAY_STYLES.intrigue })).toHaveLength(1)
    expect(parseClassifications(raw, 1)).toHaveLength(0)
    expect(roll(PLAY_STYLES.intrigue, 6, classify('Expose a Secret', 'social', 'sharp')).outcome).toBe('strongHit')
    expect(computeMechanics(classify('Expose a Secret', 'social'), { id: 'a' }, character, both(6))).toBeNull()
  })
})
