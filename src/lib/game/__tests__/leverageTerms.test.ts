import { describe, expect, it } from 'vitest'
import { carriesItOut, describeHold, givesIn, wantOf, wantWords, type Pressed, type Presser } from '../leverageTerms'

const holder = (over: Partial<Presser> = {}): Presser => ({ ambition: 60, factionId: 'ours', loyalty: 40, law: null, ...over })
const target = (over: Partial<Pressed> = {}): Pressed => ({ isPlayer: false, gold: 0, leads: null, knowsMore: false, ...over })
const seat = (over: object = {}) => ({ id: 'theirs', resources: 60, atOddsWith: [], ...over })

describe('wantOf', () => {
  it('asks for what whoever it is about could give', () => {
    expect(wantOf(holder(), target({ leads: seat() }), 2)).toEqual({ want: 'COIN' })
    expect(wantOf(holder(), target({ leads: seat({ atOddsWith: ['ours'] }) }), 2)).toEqual({ want: 'TRUCE' })
    expect(wantOf(holder(), target({ knowsMore: true }), 2)).toEqual({ want: 'SECRET' })
    expect(wantOf(holder(), target({ leads: seat({ resources: 5 }) }), 2)).toBeNull()
    expect(wantOf(holder(), target(), 3)).toBeNull()
  })
  it('turns on their own leader only when they have stopped being loyal', () => {
    const own = target({ leads: seat({ id: 'ours' }) })
    const law = { kind: 'LIGHT_DUES' as const, repeal: false }
    expect(wantOf(holder({ ambition: 90, loyalty: 60, law }), own, 3)).toBeNull()
    expect(wantOf(holder({ ambition: 90, law }), own, 3)).toEqual({ want: 'OFFICE' })
    expect(wantOf(holder({ ambition: 90, law }), own, 1)).toEqual({ want: 'LAW' })
    expect(wantOf(holder(), own, 3)).toBeNull()
  })
  it('never asks a player for more than half of what they have', () => {
    const ask = (gold: number, weight: number) => wantOf(holder(), target({ isPlayer: true, gold }), weight)
    expect(ask(500, 3)).toEqual({ want: 'COIN', amount: 75 })
    expect(ask(30, 3)).toEqual({ want: 'COIN', amount: 15 })
    expect(ask(5, 3)).toEqual({ want: 'FAVOR' })
  })
})

describe('the answer', () => {
  const steady = { selfPreservation: 50 }
  it('weighs what is asked against what the secret would cost them', () => {
    expect(givesIn(steady, 2, 'COIN', 0)).toBe(true)
    expect(givesIn(steady, 2, 'OFFICE', 0)).toBe(false)
    expect(givesIn(steady, 3, 'OFFICE', 0)).toBe(true)
    expect(givesIn({ selfPreservation: 10 }, 1, 'COIN', 0)).toBe(false)
  })
  it('gets harder each time they have paid', () => {
    expect([0, 1, 2].map((before) => givesIn(steady, 2, 'COIN', before))).toEqual([true, true, false])
  })
  it('a refusal is answered, unless whoever asked is too afraid to', () => {
    expect(carriesItOut({ selfPreservation: 50, fear: 0 }, true)).toBe(true)
    expect(carriesItOut({ selfPreservation: 80, fear: 0 }, true)).toBe(false)
    expect(carriesItOut({ selfPreservation: 80, fear: 0 }, false)).toBe(true)
    expect(carriesItOut({ selfPreservation: 50, fear: 60 }, false)).toBe(false)
  })
})

it('is put in plain words', () => {
  const terms = { want: 'COIN' as const, amount: 40, law: null, repeal: false, terms: null }
  expect(wantWords(terms)).toBe('40 gold')
  expect(wantWords({ ...terms, terms: 'the key to the vault' })).toBe('the key to the vault')
  expect(wantWords({ ...terms, want: 'LAW', law: 'HEAVY_DUES', repeal: true })).toBe('an end to heavy dues')
  expect(describeHold({ ...terms, status: 'DEFIED' }, 'Rusk', 'Mira')).toBe('Rusk is holding this over Mira and wants 40 gold. Mira refused, and Rusk has yet to act on it.')
})
