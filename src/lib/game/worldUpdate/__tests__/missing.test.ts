import { describe, expect, it } from 'vitest'
import { wikisToRevisit } from '../missing'

const wiki = (id: string, sourceUrl: string, over: object = {}) =>
  ({ id, sourceUrl, status: 'COMPLETED', essentialPages: 0, includeCategories: [], excludeCategories: [], ...over })

describe('wikisToRevisit', () => {
  it('goes back once to each wiki that was read before essentials came first', () => {
    const jobs = [wiki('b2', 'https://b.example/wiki/X'), wiki('b1', 'https://b.example/'), wiki('a', 'https://a.example')]
    expect(wikisToRevisit(jobs).map((j) => j.id)).toEqual(['b2', 'a'])
  })
  it('leaves alone one since read that way, one being read now, and one that never worked', () => {
    expect(wikisToRevisit([wiki('new', 'https://a.example', { essentialPages: 9 }), wiki('old', 'https://a.example')])).toEqual([])
    expect(wikisToRevisit([wiki('now', 'https://a.example', { status: 'RUNNING' }), wiki('old', 'https://a.example')])).toEqual([])
    expect(wikisToRevisit([wiki('bad', 'https://a.example', { status: 'FAILED' })])).toEqual([])
  })
})
