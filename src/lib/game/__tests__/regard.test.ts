import { describe, it, expect } from 'vitest'
import { describeFeelings, feel, feelsStrongly, importanceForRegard, mainReason, whoFeelsStrongly } from '../regard'

const entry = (trust: number, over = {}) => ({ trust, tension: 0, respect: 0, fear: 0, ...over })

describe('feel', () => {
  it('moves the meters within bounds and keeps what it was for', () => {
    expect(feel(undefined, { trust: -15, tension: 10 }, 'Mocked her accent')).toEqual({
      trust: -15, tension: 10, respect: 0, fear: 0, why: [{ text: 'Mocked her accent', weight: -25 }],
    })
    expect(feel(entry(-95), { trust: -20 }, 'x').trust).toBe(-100)
  })

  it('keeps the three that weighed most, not the three most recent', () => {
    let e = feel(undefined, { trust: -25 }, 'betrayal')
    for (const n of [3, 5, 4]) e = feel(e, { trust: n }, `courtesy ${n}`)
    expect(e.why!.map((m) => m.text)).toEqual(['betrayal', 'courtesy 5', 'courtesy 4'])
  })

  it('keeps who has already been told', () => {
    expect(feel({ ...entry(-30), told: ['f1:cold'] }, { trust: -5 }, 'x').told).toEqual(['f1:cold'])
  })
})

it('explains a feeling by something that points the same way', () => {
  const e = { ...entry(-30), why: [{ text: 'saved him', weight: 20 }, { text: 'robbed him', weight: -15 }] }
  expect(mainReason(e)).toBe('robbed him')
  expect(mainReason(entry(-30))).toBeUndefined()
})

it('raises importance with the strength of the feeling, either way', () => {
  expect([10, -25, 60, -110].map((t) => importanceForRegard(entry(t)))).toEqual([1, 2, 3, 4])
})

it('counts fear as a strong feeling of its own', () => {
  expect(feelsStrongly(entry(0, { fear: 50 }))).toBe(true)
  expect(whoFeelsStrongly([{ relationships: { a: entry(-30), b: entry(5) } }, { relationships: null }])).toEqual(new Set(['a']))
})

it('describes feelings by name, strongest first, leaving out anyone unmet', () => {
  const lines = describeFeelings(
    { a: entry(5), b: { ...entry(-30), why: [{ text: 'Mocked her accent', weight: -30 }] }, hidden: entry(-90) },
    new Map([['a', 'Oren'], ['b', 'Mira']])
  )
  expect(lines).toEqual([
    'Mira: trust -30, tension 0, respect 0, fear 0 (because: Mocked her accent)',
    'Oren: trust 5, tension 0, respect 0, fear 0',
  ])
})
