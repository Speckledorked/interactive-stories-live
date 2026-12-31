import { describe, it, expect } from 'vitest'
import { decideHomecoming } from '../homecomingTick'

const from = (toLocationId: string, count: number) => ({ toLocationId, count })
const decide = (flights: any[], returned: number, havens: Record<string, number | null>) => {
  const { total, byHaven } = decideHomecoming(flights, returned, new Map(Object.entries(havens)))
  return { total, byHaven: Object.fromEntries(byHaven) }
}

describe('decideHomecoming', () => {
  it('brings back a share of those still away, first to leave first', () => {
    expect(decide([from('a', 5), from('b', 95)], 0, { a: 500, b: 500 })).toEqual({ total: 10, byHaven: { a: 5, b: 5 } })
  })

  it('takes those already home off the front of the list', () => {
    expect(decide([from('a', 5), from('b', 95)], 5, { a: 500, b: 500 })).toEqual({ total: 10, byHaven: { b: 10 } })
  })

  it('never brings home more than left', () => {
    expect(decide([from('a', 3)], 0, { a: 500 }).total).toBe(3)
    expect(decide([from('a', 3)], 3, { a: 500 }).total).toBe(0)
    expect(decide([from('a', 3)], 99, { a: 500 }).total).toBe(0)
  })

  it('never empties a haven below zero, but does not need to know its size', () => {
    expect(decide([from('a', 50), from('b', 50)], 0, { a: 2, b: 500 })).toEqual({ total: 10, byHaven: { a: 2, b: 8 } })
    expect(decide([from('a', 50)], 0, { a: null })).toEqual({ total: 5, byHaven: { a: 5 } })
  })
})
