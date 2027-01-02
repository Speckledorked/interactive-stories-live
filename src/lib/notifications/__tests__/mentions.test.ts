// src/lib/notifications/__tests__/mentions.test.ts
import { describe, it, expect } from 'vitest'
import { detectMentions } from '../mentions'

describe('detectMentions', () => {
  const members = [
    { userId: 'u1', name: 'Alice' },
    { userId: 'u2', name: null },
    { userId: 'u3', name: 'Bob' },
    { userId: 'author', name: 'Author' },
  ]

  it('matches a mention by display name, case-insensitively', () => {
    expect(detectMentions('Hey @alice, check this out', members, 'author')).toEqual(['u1'])
  })

  it('matches nobody for a member who has not picked a name', () => {
    expect(detectMentions('cc @ everyone', members, 'author')).toEqual([])
  })

  it('never mentions the author of their own message', () => {
    expect(detectMentions('@author talking to myself', members, 'author')).toEqual([])
  })

  it('matches multiple distinct mentions', () => {
    const result = detectMentions('@alice and @bob should see this', members, 'author')
    expect(result.sort()).toEqual(['u1', 'u3'])
  })

  it('deduplicates repeated mentions of the same person', () => {
    expect(detectMentions('@alice @alice @alice', members, 'author')).toEqual(['u1'])
  })

  it('returns nothing when there is no @ at all', () => {
    expect(detectMentions('no mentions here', members, 'author')).toEqual([])
  })
})
