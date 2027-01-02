import { describe, expect, it } from 'vitest'
import { notesVisibleTo, notesVisibleToWithFilter } from '../visibility'

describe('notesVisibleTo', () => {
  it('lets a member see only their own private notes, plus shared and GM notes', () => {
    expect(notesVisibleTo('u1')).toEqual({
      OR: [
        { authorId: 'u1', visibility: 'PRIVATE' },
        { visibility: 'SHARED' },
        { visibility: 'GM' },
      ],
    })
  })
})

describe('notesVisibleToWithFilter', () => {
  it('keeps PRIVATE scoped to the caller', () => {
    expect(notesVisibleToWithFilter('u1', 'PRIVATE')).toEqual({
      visibility: 'PRIVATE',
      authorId: 'u1',
    })
  })

  it('leaves SHARED and GM visible to every member', () => {
    expect(notesVisibleToWithFilter('u1', 'SHARED')).toEqual({ visibility: 'SHARED' })
    expect(notesVisibleToWithFilter('u1', 'GM')).toEqual({ visibility: 'GM' })
  })
})
