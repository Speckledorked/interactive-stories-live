// src/lib/game/__tests__/clockEventTitle.test.ts
//
// The Rumors feed renders a PUBLIC TimelineEvent's `title` verbatim. These
// are the two properties that keep a system status out of it.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { globSync } from 'glob'
import { clockEventTitle } from '../clockEventTitle'

describe('clockEventTitle', () => {
  it('leaves a successful clock name exactly as authored', () => {
    // Names arrive in every grammatical shape, so none of them may be
    // suffixed: there is no ending that reads correctly after all three.
    for (const name of [
      'Sanctified Chainbreak',
      'Jason Asano and Boris Ket Lundi Join Forces',
      'The Silver Ward Sanctification Push Begins',
    ]) {
      expect(clockEventTitle(name, 'succeeded')).toBe(name)
    }
  })

  it('marks a failure, because a named scheme in the feed otherwise reads as having worked', () => {
    expect(clockEventTitle('Sanctified Chainbreak', 'failed')).toBe('Sanctified Chainbreak — Undone')
  })

  it('never emits the words a job status would use', () => {
    for (const outcome of ['succeeded', 'failed'] as const) {
      const title = clockEventTitle('Some Scheme', outcome)
      expect(title).not.toMatch(/Complete!|Failed\b/)
      expect(title).not.toContain('!')
    }
  })
})

describe('no module titles a timeline event with a job status', () => {
  it('has no "Complete!" or "- Failed" title literal left anywhere', () => {
    // A regression guard, not a style rule. Two separate modules grew the
    // same `${clock.name} - Complete!` title independently, and both shipped
    // it to players for months. A third would too.
    const offenders: string[] = []
    const files = globSync(join(__dirname, '..', '..', '**', '*.ts'), {
      ignore: ['**/__tests__/**', '**/node_modules/**'],
    })

    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const [, title] of source.matchAll(/\btitle:\s*`([^`]*)`/g)) {
        if (/Complete!|-\s*Failed\b/.test(title)) {
          offenders.push(`${file.split('/src/')[1]}: ${title}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })
})
