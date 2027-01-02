import { describe, expect, it } from 'vitest'
import { notesVisibleTo, notesVisibleToWithFilter } from '../visibility'

describe('notesVisibleTo', () => {
  it('lets a member see only their own private notes and shared notes', () => {
    expect(notesVisibleTo('u1', false)).toEqual({
      OR: [
        { authorId: 'u1', visibility: 'PRIVATE' },
        { visibility: 'SHARED' },
      ],
    })
  })

  it('lets a host also see GM notes', () => {
    expect(notesVisibleTo('u1', true).OR).toContainEqual({ visibility: 'GM' })
  })
})

describe('notesVisibleToWithFilter', () => {
  it('keeps PRIVATE scoped to the caller', () => {
    expect(notesVisibleToWithFilter('u1', 'PRIVATE', false)).toEqual({
      visibility: 'PRIVATE',
      authorId: 'u1',
    })
  })

  it('leaves SHARED visible to every member', () => {
    expect(notesVisibleToWithFilter('u1', 'SHARED', false)).toEqual({ visibility: 'SHARED' })
  })

  it('lets a host filter to GM notes', () => {
    expect(notesVisibleToWithFilter('u1', 'GM', true)).toEqual({ visibility: 'GM' })
  })

  it('returns no rows when a non-host asks for GM notes', () => {
    expect(notesVisibleToWithFilter('u1', 'GM', false)).toEqual({ id: '' })
  })
})
