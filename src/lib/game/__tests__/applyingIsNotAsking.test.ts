// The line between the story and the world (#642). The narrator proposes, in
// the shape src/lib/contract sets. The code that applies it decides, and can
// reach nothing that asks a model: what happens to the world never depends on
// a second opinion nobody sees.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { importClosure, SRC_ROOT, trail } from './importClosure'

const game = join(SRC_ROOT, 'lib', 'game')
const appliers = [
  join(game, 'stateUpdater.ts'),
  ...readdirSync(join(game, 'worldUpdaters')).filter((f) => f.endsWith('.ts')).map((f) => join(game, 'worldUpdaters', f)),
]
const contract = readdirSync(join(SRC_ROOT, 'lib', 'contract')).filter((f) => f.endsWith('.ts')).map((f) => join(SRC_ROOT, 'lib', 'contract', f))

const reachingAI = (roots: string[]) => {
  const closure = importClosure(roots)
  return [...closure.keys()].filter((f) => f.includes('/lib/ai/')).map((f) => trail(closure, f))
}

describe('applying a turn asks no model', () => {
  it('reaches nothing in lib/ai from the code that changes the world', () => {
    expect(appliers.length).toBeGreaterThan(8)
    expect(reachingAI(appliers)).toEqual([])
  })

  it('keeps the contract free of both sides', () => {
    const closure = importClosure(contract)
    expect([...closure.keys()].filter((f) => /\/lib\/(ai|game)\//.test(f)).map((f) => trail(closure, f))).toEqual([])
  })
})
