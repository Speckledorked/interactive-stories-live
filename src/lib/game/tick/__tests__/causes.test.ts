import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { causesOf, matchesCause, EVENT_CAUSES, ROOT_EVENTS, type CausalEvent } from '../causes'
import type { WorldChange } from '../types'

const change = (over: Partial<WorldChange>): WorldChange => ({
  entityType: 'FACTION', entityId: 'a', entityName: 'A', campaignId: 'c', field: 'goal',
  previousValue: 'x', newValue: 'y', reason: '', significant: true, importance: 'NORMAL', ...over,
})
const event = (over: Partial<CausalEvent>): CausalEvent => ({
  type: 'faction.stability', targetId: 'a', relatedIds: [], previousValue: '60', newValue: '40', turnNumber: 9, ...over,
})

describe('matchesCause', () => {
  const fell = { type: 'faction.stability', target: ['a'], direction: 'down' as const, within: 3 }
  it('wants the right event, about the right party, moving the right way, recently', () => {
    expect(matchesCause(fell, event({}), 10)).toBe(true)
    expect(matchesCause(fell, event({ type: 'faction.resources' }), 10)).toBe(false)
    expect(matchesCause(fell, event({ targetId: 'b' }), 10)).toBe(false)
    expect(matchesCause(fell, event({ newValue: '70' }), 10)).toBe(false)
    expect(matchesCause(fell, event({ turnNumber: 6 }), 10)).toBe(false)
    expect(matchesCause(fell, event({ turnNumber: 11 }), 10)).toBe(false)
  })
  it('finds a party on either side of an event', () => {
    const war = { type: 'faction.warDeclared', involves: ['a', 'b'] }
    const declared = event({ type: 'faction.warDeclared', targetId: 'b', relatedIds: ['a', 'place'] })
    expect(matchesCause(war, declared, 10)).toBe(true)
    expect(matchesCause(war, { ...declared, relatedIds: ['z'] }, 10)).toBe(false)
  })
})

describe('causesOf', () => {
  it('leaves what a scene decided to the scene', () => {
    expect(causesOf(change({ field: 'ambitionCommitted' }))).not.toEqual([])
    expect(causesOf(change({ field: 'ambitionCommitted', origin: 'sceneResolution' }))).toEqual([])
  })
  it('prefers what the handler knew, including that nothing did', () => {
    expect(causesOf(change({ field: 'resources', causes: [] }))).toEqual([])
  })
  it('drops a cause that names nobody, which would match everybody', () => {
    expect(causesOf(change({ field: 'warResolved' }))).toEqual([])
    expect(causesOf(change({ field: 'ambitionTargeted', relatedIds: [] }))).toEqual([])
  })
})

describe('coverage', () => {
  // A new event with no entry would silently end every chain that reaches it.
  it('has an answer for every event the tick announces', () => {
    const dir = join(__dirname, '..')
    const missing: string[] = []
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const blocks = readFileSync(join(dir, file), 'utf8').split(/(?=entityType: ')/).slice(1)
      for (const block of blocks) {
        const type = block.match(/^entityType: '(\w+)'/)![1].toLowerCase()
        const body = block.slice(0, block.search(/\n\s*\}\)?,?\n(?!\s*(causes|relatedIds))/) + 1 || undefined)
        const field = body.match(/field: '(\w+)'/)?.[1]
        if (!field || /significant: false/.test(body) || /\bcauses\b/.test(body)) continue
        const key = `${type}.${field}`
        if (!(key in EVENT_CAUSES) && !(key in ROOT_EVENTS)) missing.push(`${file}: ${key}`)
      }
    }
    expect(missing).toEqual([])
  })
})
