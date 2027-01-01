import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// Every campaign reads these examples. A word that belongs to one setting
// gets copied into all the others.
const ONE_SETTINGS_WORDS = /essence|awakening stone|outworlder|iron[- ]rank|adventure society/i

const lines = (file: string) =>
  readFileSync(file, 'utf8').split('\n').map((text, i) => ({ at: `${file}:${i + 1}`, text })).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l.text))

describe('prompts and templates', () => {
  it('use no one setting\'s vocabulary', () => {
    const files = ['src/lib/ai', 'src/lib/templates'].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)))
    expect(files.length).toBeGreaterThan(20)
    expect(files.flatMap(lines).filter((l) => ONE_SETTINGS_WORDS.test(l.text)).map((l) => l.at)).toEqual([])
  })
})
