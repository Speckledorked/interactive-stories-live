import { describe, expect, it } from 'vitest'
import { cardsComing } from '../takenCards'

const NOW = 1_000_000_000
const ago = (seconds: number) => new Date(NOW - seconds * 1000)
const card = (createdAt: number, takenAt?: number, replacedAt?: number) => ({
  createdAt: ago(createdAt), takenAt: takenAt === undefined ? null : ago(takenAt), replacedAt: replacedAt === undefined ? null : ago(replacedAt),
})

describe('cardsComing', () => {
  it('counts a taken card until the new one is in', () => {
    expect(cardsComing([card(900), card(900, 5)], NOW)).toBe(1)
    expect(cardsComing([card(900), card(900, 9, 8)], NOW)).toBe(1)
    expect(cardsComing([card(900), card(900, 9, 8), card(1)], NOW)).toBe(0)
  })
  it('counts two being written at once apart', () => {
    expect(cardsComing([card(900, 9, 8), card(900, 7, 6), card(1)], NOW)).toBe(1)
  })
  it('does not wait on one whose writing died, or on none', () => {
    expect(cardsComing([card(900, 200, 190)], NOW)).toBe(0)
    expect(cardsComing([card(900)], NOW)).toBe(0)
  })
})
