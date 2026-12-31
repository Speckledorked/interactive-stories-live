import { describe, it, expect } from 'vitest'
import { LAWS, LAW_KINDS, campOf, feelsAbout } from '../../laws'
import { leaderHolds, sideOf } from '../../rule'
import { decideAnswer, decideLaw, decidePetition, loyaltyDrift, underLaws } from '../politicsTick'

const GOALS = { SWORDS: 'war', COFFERS: 'gold', COMMONS: 'the poor', ORDER: 'tradition' }
const person = (id: string, camp: keyof typeof GOALS, loyalty = 50, over: object = {}) =>
  ({ id, name: id, importance: 2, description: null, goals: GOALS[camp], disposition: { loyalty, ambition: 50, selfPreservation: 50 }, factionRole: 'MEMBER', locationId: null, ...over })
const house = (over: object = {}) =>
  ({ id: 'f', name: 'House Vale', campaignId: 'c', resources: 50, stability: 50, military: 50, leaderCharacterId: null, leaderCharacter: null, laws: [], matters: [], members: [person('lord', 'ORDER', 50, { factionRole: 'LEADER', importance: 4 })], ...over }) as any
const law = (kind: string, turnEnacted = 0) => ({ id: kind, kind, turnEnacted })

describe('the laws themselves', () => {
  it('each does something, pleases somebody and angers somebody else', () => {
    for (const kind of LAW_KINDS) {
      const l = LAWS[kind]
      expect(l.resources || l.stability || l.military || l.hold, kind).toBeTruthy()
      expect(l.pleases.length && l.angers.length, kind).toBeTruthy()
      expect(l.pleases.filter((c) => l.angers.includes(c)), kind).toEqual([])
      if (l.against) expect(LAWS[l.against].against, kind).toBe(kind)
    }
  })

  it('no camp is without a law it wants and one it hates', () => {
    for (const camp of Object.keys(GOALS) as Array<keyof typeof GOALS>) {
      expect(LAW_KINDS.some((k) => feelsAbout(camp, k) > 0), camp).toBe(true)
      expect(LAW_KINDS.some((k) => feelsAbout(camp, k) < 0), camp).toBe(true)
    }
  })

  it('people stand for what is written about them, and always for something', () => {
    for (const [camp, goals] of Object.entries(GOALS)) expect(campOf({ id: 'x', goals })).toBe(camp)
    expect(campOf({ id: 'x' })).toBe(campOf({ id: 'x', description: '' }))
  })
})

describe('living under laws', () => {
  it('loyalty settles, however long the player is away', () => {
    const after = (start: number, laws: any[], camp: any) => {
      let loyalty = start
      for (let i = 0; i < 500; i++) loyalty += loyaltyDrift(loyalty, laws, camp)
      return loyalty
    }
    expect(after(50, ['HEAVY_DUES'], 'COMMONS')).toBe(35)
    expect(after(50, ['HEAVY_DUES', 'CALL_TO_ARMS'], 'COMMONS')).toBe(20)
    expect(after(50, ['OPEN_COUNCIL'], 'COMMONS')).toBe(65)
    // A law somebody likes does not cool those already more loyal than that.
    expect(after(90, ['OPEN_COUNCIL'], 'COMMONS')).toBe(90)
    expect(after(42, [], 'COMMONS')).toBe(42)
  })

  it('laws alone never ruin a faction or make it untouchable', () => {
    expect(underLaws(26, -2)).toBe(25)
    expect(underLaws(12, -2)).toBe(12)
    expect(underLaws(74, 2)).toBe(75)
    expect(underLaws(90, 2)).toBe(90)
    expect(underLaws(50, 0)).toBe(50)
  })
})

describe('an NPC leader', () => {
  it('meets trouble the way they would, and stops what is hurting', () => {
    expect(decideLaw(house({ stability: 20 }), false)).toMatchObject({ kind: 'MARTIAL_LAW', enact: true })
    const gentle = house({ stability: 20, members: [person('lord', 'COMMONS', 50, { factionRole: 'LEADER' })] })
    expect(decideLaw(gentle, false)).toMatchObject({ kind: 'OPEN_COUNCIL', enact: true })
    expect(decideLaw(house({ resources: 10 }), false)).toMatchObject({ kind: 'HEAVY_DUES', enact: true })
    expect(decideLaw(house(), true)).toMatchObject({ kind: 'CALL_TO_ARMS', enact: true })
    expect(decideLaw(house({ stability: 20, laws: [law('HEAVY_DUES')] }), false)).toMatchObject({ kind: 'HEAVY_DUES', enact: false })
    expect(decideLaw(house({ members: [] }), true)).toBeNull()
  })

  it('never undoes next turn what it does this turn', () => {
    for (const resources of [10, 50, 90]) for (const stability of [20, 50, 90]) for (const military of [10, 50, 90])
      for (const atWar of [true, false]) for (const camp of Object.keys(GOALS) as any[]) {
        const f = house({ resources, stability, military, members: [person('lord', camp, 50, { factionRole: 'LEADER' })] })
        const seen = new Set<string>()
        for (let i = 0; i < 12; i++) {
          const wants = decideLaw(f, atWar)
          if (!wants) break
          const key = `${wants.kind}:${wants.enact}`
          expect(seen.has(key), `${camp} ${resources}/${stability}/${military} war=${atWar} ${key}`).toBe(false)
          seen.add(key)
          f.laws = wants.enact
            ? [...f.laws.filter((l: any) => l.kind !== LAWS[wants.kind].against), law(wants.kind)]
            : f.laws.filter((l: any) => l.kind !== wants.kind)
        }
      }
  })

  it('drops a costly law once it has done its work', () => {
    const under = (stability: number, resources: number) => decideLaw(house({ stability, resources, laws: [law('CLOSED_BORDERS')] }), false)
    expect(under(90, 50)).toMatchObject({ kind: 'CLOSED_BORDERS', enact: false })
    // Still needed, or cheap enough not to matter.
    expect(under(50, 50)).toBeNull()
    expect(under(90, 90)).toBeNull()
  })

  it('grants what most of their people want and the faction can bear', () => {
    const ask = { kind: 'PETITION', law: 'LIGHT_DUES', repeal: false } as any
    const commons = [person('a', 'COMMONS'), person('b', 'COMMONS')]
    expect(decideAnswer(house({ members: commons }), ask)).toBe('GRANT')
    expect(decideAnswer(house({ members: commons, resources: 10 }), ask)).toBe('REFUSE')
    expect(decideAnswer(house({ members: [person('a', 'COFFERS')] }), ask)).toBe('REFUSE')
    // There is no room for a fourth law.
    expect(decideAnswer(house({ members: commons, laws: [law('CALL_TO_ARMS'), law('MARTIAL_LAW'), law('OPEN_BORDERS')] }), ask)).toBe('REFUSE')
  })
})

describe('people with something to say', () => {
  it('the least loyal asks first, for the end of what they hate before anything new', () => {
    const members = [person('content', 'COMMONS', 80), person('sour', 'COMMONS', 40), person('worse', 'COFFERS', 30)]
    expect(decidePetition(house({ members, laws: [law('HEAVY_DUES')] }))).toEqual({ npcId: 'sour', law: 'HEAVY_DUES', repeal: true })
    expect(decidePetition(house({ members: [members[0]] }))).toBeNull()
  })

  it('takes sides by loyalty, and by what the player has been to them', () => {
    const plotter = person('plotter', 'SWORDS', 10)
    const f = house({ members: [plotter] })
    expect(sideOf(f, person('loyal', 'SWORDS', 60) as any, plotter as any)).toBe('LEADER')
    expect(sideOf(f, person('torn', 'SWORDS', 45) as any, plotter as any)).toBe('CHALLENGER')
    expect(sideOf(f, person('torn', 'ORDER', 45) as any, plotter as any)).toBeNull()
    f.leaderCharacter = { id: 'pc', name: 'Arden', relationships: { torn: { trust: 20, tension: 0, respect: 0, fear: 0 } } }
    expect(sideOf(f, person('torn', 'ORDER', 45) as any, plotter as any)).toBe('LEADER')
  })

  it('a leader falls when enough weight is behind somebody else', () => {
    const plotter = person('plotter', 'SWORDS', 10, { importance: 4 }) as any
    const player = { leaderCharacterId: 'pc', leaderCharacter: { id: 'pc', name: 'Arden', relationships: {} } }
    expect(leaderHolds(house({ ...player, members: [plotter, person('a', 'ORDER', 70)] }), plotter)).toBe(true)
    expect(leaderHolds(house({ ...player, stability: 20, members: [plotter, person('a', 'ORDER', 20)] }), plotter)).toBe(false)
  })
})
