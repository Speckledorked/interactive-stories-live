import { describe, it, expect } from 'vitest'
import { beliefAbout, type HeardNews } from '../hearsay'
import { explainFactionGoalReassessment } from '../factionTick'
import { decideWarDeclaration } from '../warTick'

const news = (over: Partial<HeardNews> = {}): HeardNews => ({
  turnNumber: 5, distorted: false, distortionFlavor: null, aboutFactionId: 'rival',
  type: 'faction.stability', newValue: '50', ...over,
})
const believe = (...items: HeardNews[]) => beliefAbout(items, 'us', 'rival')?.stability

describe('beliefAbout', () => {
  it('is undefined when nothing heard is about the rival', () => {
    expect(believe()).toBeUndefined()
    expect(believe(news({ aboutFactionId: 'other' }))).toBeUndefined()
    expect(believe(news({ newValue: '' }))).toBeUndefined()
  })

  it('bends the way the telling bent', () => {
    expect(believe(news())).toBe(50)
    expect(believe(news({ distorted: true, distortionFlavor: 'EXAGGERATED' }))).toBe(30)
    expect(believe(news({ distorted: true, distortionFlavor: 'MINIMIZED' }))).toBe(70)
  })

  it('hears news about the wrong party as news about the rival, but never about itself', () => {
    const wrong = { distorted: true, distortionFlavor: 'ATTRIBUTED_WRONG' as const, newValue: '12' }
    expect(believe(news({ ...wrong, aboutFactionId: 'other' }))).toBe(12)
    expect(believe(news({ ...wrong, aboutFactionId: 'us' }))).toBeUndefined()
    expect(believe(news({ ...wrong, aboutFactionId: 'rival' }))).toBeUndefined()
  })

  it('believes the latest thing it heard, whatever order it arrives in', () => {
    const lie = news({ type: 'faction.rumor', newValue: 'WEAK', turnNumber: 6 })
    expect(believe(news({ newValue: '80' }), lie)).toBe(10)
    expect(believe(lie, news({ newValue: '80' }))).toBe(10)
    expect(believe(lie, news({ newValue: '80', turnNumber: 7 }))).toBe(80)
  })
})

describe('decideWarDeclaration on a belief', () => {
  const attacker = { id: 'us', military: 80, goal: 'EXPAND' as const, stability: 60, influence: 60 }
  const feared = { id: 'rival', military: 80, stability: 90, threatLevel: 5 }
  const prize = [{ id: 'l1', ownerFactionId: 'rival', isContested: true }]

  it('attacks a feared, stable rival it has been told is crumbling', () => {
    expect(decideWarDeclaration(attacker, feared, prize)).toMatchObject({ shouldDeclare: false, threatDeterrence: true })
    expect(decideWarDeclaration(attacker, { ...feared, believedStability: 10 }, prize).shouldDeclare).toBe(true)
  })

  it('misses a real opening it has been told is not there', () => {
    const weaker = { ...attacker, military: 50 }
    const crumbling = { id: 'rival', military: 80, stability: 10 }
    expect(decideWarDeclaration(weaker, crumbling, prize).shouldDeclare).toBe(true)
    expect(decideWarDeclaration(weaker, { ...crumbling, believedStability: 90 }, prize).shouldDeclare).toBe(false)
  })
})

describe('a rival, as its enemy has heard of it', () => {
  const goal = (over: object) => explainFactionGoalReassessment({ resources: 80, stability: 60, military: 50, goal: 'CONSOLIDATE', hasRival: true, ...over })
  it('is worth moving against sooner when it is said to be failing', () => {
    expect(goal({}).goal).toBe('CONSOLIDATE')
    expect(goal({ rivalSeems: 'FAILING' })).toMatchObject({ goal: 'DESTABILIZE_RIVAL', driver: 'news' })
    expect(goal({ rivalSeems: 'FAILING', military: 10 }).goal).toBe('CONSOLIDATE')
  })
  it('is left alone when it is said to be sound', () => {
    expect(goal({ military: 90 })).toMatchObject({ goal: 'DESTABILIZE_RIVAL', driver: 'rival' })
    expect(goal({ military: 90, rivalSeems: 'SOUND' })).toMatchObject({ goal: 'EXPAND', driver: 'news' })
    expect(goal({ military: 90, rivalSeems: 'SOUND', hasRival: false }).driver).toBe('strength')
  })
})
