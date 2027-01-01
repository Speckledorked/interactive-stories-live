import { describe, expect, it } from 'vitest'
import { buildPortraitPrompt, pictureRefused } from '../imageGeneration'

const wren = { name: 'Wren', looks: 'Tall, grey-eyed', universe: 'Grimdark' }

describe('buildPortraitPrompt', () => {
  it.each(['she/her', 'They/Them', 'he, him'])('passes on %s', (pronouns) => {
    expect(buildPortraitPrompt({ ...wren, pronouns })).toContain(`Wren (${pronouns}).`)
  })

  it.each(['Bad/Ass', 'he/who must not be named!', '', null])('leaves out %s', (pronouns) => {
    expect(buildPortraitPrompt({ ...wren, pronouns })).toContain('Wren. Tall')
  })

  it('can do without a name', () => {
    expect(buildPortraitPrompt({ ...wren, name: null, pronouns: null })).toMatch(/background\.\s+Tall/)
  })
})

describe('pictureRefused', () => {
  it('knows a refusal from a failure', () => {
    expect(pictureRefused({ status: 400, message: "400 Response content blocked by label 'Profanity'." })).toBe(true)
    expect(pictureRefused({ status: 400, message: 'Unsupported size' })).toBe(false)
    expect(pictureRefused({ status: 503, message: 'blocked' })).toBe(false)
    expect(pictureRefused(null)).toBe(false)
  })
})
