import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, it, expect } from 'vitest'
import { playerName } from '../playerName'

describe('playerName', () => {
  it('uses the name they picked, and never an email', () => {
    expect(playerName({ name: ' Ada ' })).toBe('Ada')
    expect(playerName({ name: null, email: 'ada@example.com' } as { name: null })).toBe('A player')
    expect(playerName({ name: '  ' }, 'Wren')).toBe('A player (Wren)')
    expect(playerName(null)).toBe('A player')
  })
})

describe('what one player is sent about another', () => {
  const filesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === '__tests__' ? [] : e.isDirectory() ? filesIn(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [])

  it('never includes an email address', () => {
    const files = ['src/app/api/campaigns', 'src/app/api/friends', 'src/app/api/join', 'src/lib/game', 'src/lib/export']
      .flatMap((dir) => filesIn(join(process.cwd(), dir)))
    expect(files.length).toBeGreaterThan(50)
    expect(files.filter((f) => /\bemail: true\b/.test(readFileSync(f, 'utf8')))).toEqual([])
  })
})
