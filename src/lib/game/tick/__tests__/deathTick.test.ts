import { describe, it, expect } from 'vitest'
import { dangersOf, whoDies, DEATH_PCT, type Mortal, type Peril } from '../deathTick'

const person = (id: string, over: Partial<Mortal> = {}): Mortal => ({
  id, name: id, importance: 3, factionId: null, factionRole: null, locationId: null, description: null, goals: null, ...over,
})
const event = (type: string, over: Partial<Peril> = {}): Peril => ({
  id: 'e1', type, targetId: 'ash', targetName: 'House Ash', previousValue: null, newValue: null, relatedIds: [], locationId: null, ...over,
})
const names = new Map([['thorn', 'House Thorn'], ['ford', 'the Ford']])
const ids = (people: Mortal[]) => people.map((p) => p.id)

describe('who an event could kill', () => {
  it('a battle: whoever fights for either side or was standing there, the losers likeliest', () => {
    const people = [
      person('soldier', { factionId: 'thorn', description: 'a veteran soldier and captain of the guard' }),
      person('clerk', { factionId: 'thorn', description: 'a merchant who counts coin and trade', locationId: 'elsewhere' }),
      person('cook', { factionId: 'ash', description: 'a merchant who counts coin and trade', locationId: 'ford' }),
      person('bystander', { locationId: 'ford' }),
    ]
    const [lost, won] = dangersOf(event('faction.battle', { relatedIds: ['thorn', 'ford'], locationId: 'ford' }), people, [], names)
    expect(ids(lost.who)).toEqual(['soldier'])
    expect(ids(won.who)).toEqual(['cook'])
    expect(lost.pct).toBeGreaterThan(won.pct)
    expect(lost.reason('Joss')).toBe('Joss was killed when House Ash beat House Thorn at the Ford')
  })

  it('a struggle to lead: whoever lost it', () => {
    const people = [person('old'), person('rival')]
    const handover = event('npc.factionRole', { targetId: 'rival', newValue: 'LEADER', relatedIds: ['ash', 'old'] })
    const settled = (newValue: string) => event('faction.challengeSettled', { newValue, relatedIds: ['rival'] })
    expect(ids(dangersOf(settled('OUSTED'), people, [handover], names)[0].who)).toEqual(['old'])
    expect(ids(dangersOf(settled('HELD'), people, [], names)[0].who)).toEqual(['rival'])
    expect(dangersOf(settled('BOUGHT_OFF'), people, [], names)).toEqual([])
    expect(dangersOf(settled('STEPPED_DOWN'), people, [handover], names)).toEqual([])
  })

  it('a town: only the turn it falls into ruin', () => {
    const people = [person('local', { locationId: 'ford' })]
    const fell = (previousValue: string, newValue: string) =>
      dangersOf(event('location_condition.conditionScore', { targetId: 'ford', targetName: 'the Ford', previousValue, newValue }), people, [], names)
    expect(ids(fell('26', '22')[0].who)).toEqual(['local'])
    expect(fell('22', '18')).toEqual([])
    expect(fell('18', '30')).toEqual([])
  })
})

describe('whether it does', () => {
  const danger = { pct: DEATH_PCT.OUSTED, who: [person('old')], reason: (n: string) => n }
  const times = (close: Set<string>) => Array.from({ length: 2000 }, (_, i) => whoDies(danger, `event-${i}`, close)).filter(Boolean).length

  it('comes out near the odds, and nearer half for somebody a player is tied to', () => {
    expect(times(new Set()) / 2000).toBeGreaterThan(0.25)
    expect(times(new Set()) / 2000).toBeLessThan(0.35)
    expect(times(new Set(['old'])) / 2000).toBeLessThan(0.2)
  })

  it('takes nobody when nobody was there', () => {
    expect(whoDies({ ...danger, who: [] }, 'e', new Set())).toBeNull()
  })
})
