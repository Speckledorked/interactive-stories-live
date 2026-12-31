import { describe, it, expect } from 'vitest'
import { decideEmployer, openToOffers, decideTestimony } from '../allegianceTick'

const faction = (id: string, resources: number, over = {}) => ({ id, name: id, resources, stability: 50, leaderCharacterId: null, ...over })
const person = (over = {}) => ({ factionId: null as string | null, loyalty: undefined as number | undefined, homeOwnerId: null as string | null, ...over })

describe('decideEmployer', () => {
  it('has whoever holds a place take on the people in it, unless they are broke', () => {
    expect(decideEmployer(person({ homeOwnerId: 'b' }), [faction('a', 90), faction('b', 50)])?.id).toBe('b')
    expect(decideEmployer(person({ homeOwnerId: 'b' }), [faction('a', 90), faction('b', 10)])?.id).toBe('a')
    expect(decideEmployer(person(), [faction('a', 50)])).toBeNull()
  })

  it('only buys people away from a side that is failing or has lost them', () => {
    const rich = faction('rich', 90)
    const at = (own: ReturnType<typeof faction>, loyalty?: number) => decideEmployer(person({ factionId: 'own', loyalty }), [own, rich])?.id
    expect(at(faction('own', 50))).toBeUndefined()
    expect(at(faction('own', 10))).toBe('rich')
    expect(at(faction('own', 50, { stability: 10 }))).toBe('rich')
    expect(at(faction('own', 50), 20)).toBe('rich')
  })

  it('never hires on a player\'s behalf', () => {
    expect(decideEmployer(person(), [faction('pc', 90, { leaderCharacterId: 'char1' })])).toBeNull()
  })
})

describe('decideTestimony', () => {
  const entry = (trust: number, over = {}) => ({ trust, tension: 0, respect: 0, fear: 0, ...over })

  it('takes a strong feeling, and says so once to each faction', () => {
    expect(decideTestimony(entry(-24), 'f1')).toBe(0)
    expect(decideTestimony(entry(-25), 'f1')).toBe(-1)
    expect(decideTestimony(entry(25), 'f1')).toBe(1)
    expect(decideTestimony(entry(-25, { told: ['f1:cold'] }), 'f1')).toBe(0)
    expect(decideTestimony(entry(-25, { told: ['f1:cold'] }), 'f2')).toBe(-1)
    // They have since come round, and will say that too.
    expect(decideTestimony(entry(25, { told: ['f1:cold'] }), 'f1')).toBe(1)
  })

  it('is silenced by fear, but only about a grievance', () => {
    expect(decideTestimony(entry(-60, { fear: 50 }), 'f1')).toBe(0)
    expect(decideTestimony(entry(60, { fear: 50 }), 'f1')).toBe(1)
  })
})

describe('openToOffers', () => {
  it('comes round for everybody sooner or later, not just most people', () => {
    const everReady = (id: string) => Array.from({ length: 150 }, (_, turn) => turn + 1).some((turn) => openToOffers(id, turn))
    const never = Array.from({ length: 2000 }, (_, i) => `cmybu31k${(i * 7919).toString(36).padStart(17, '0')}`).filter((id) => !everReady(id))
    expect(never).toEqual([])
  })
})
