import { describe, expect, it } from 'vitest'
import { lastWords, nextStep } from '../nextStep'

const tre = { id: 'a', name: 'Ines', userId: 'me' }
const dunk = { id: 'b', name: 'Oren', userId: 'you' }
const party = [tre, dunk]
const scene = (over = {}) => ({ status: 'AWAITING_ACTIONS', currentExchange: 1, playerActions: [], sceneIntroText: 'The bell rings. Nobody is near it.', ...over })
const step = (scenes: object[], who = party) => nextStep({ userId: 'me', party: who, scenes: scenes as any })
const acted = (...ids: string[]) => ids.map((userId) => ({ userId, exchangeNumber: 1 }))

describe('nextStep', () => {
  it('sends somebody with no character to make one, and somebody whose character died to make another', () => {
    expect(step([], [dunk])).toMatchObject({ goes: 'create', line: 'Nobody here knows you yet.' })
    expect(step([scene()], [{ ...tre, isAlive: false } as any, dunk])).toMatchObject({ goes: 'create', line: 'Ines is gone.' })
  })
  it('says whose move it is', () => {
    expect(step([scene()])).toMatchObject({ line: 'Your move, Ines.', detail: 'The bell rings. Nobody is near it.', quoted: true, goes: 'story' })
    expect(step([scene({ playerActions: acted('me') })]).line).toBe('Waiting on Oren.')
    expect(step([scene({ playerActions: acted('me', 'you') })]).line).toBe('What happens next is being told.')
    expect(step([scene({ status: 'RESOLVING' })]).line).toBe('What happens next is being told.')
    expect(step([scene({ isPaused: true })]).line).toBe('The scene is paused.')
  })
  it('never tells of a scene the player is not in', () => {
    const elsewhere = scene({ participants: { scoped: true, characterIds: ['b'] }, sceneIntroText: 'Oren finds the key under the stair.' })
    expect(step([elsewhere])).toEqual({ line: 'The story has not begun.', detail: 'Ines is ready.', action: 'Begin the first scene', goes: 'story' })
    expect(JSON.stringify(step([elsewhere, scene({ status: 'RESOLVED' })]))).not.toContain('key')
  })
  it('offers the next scene when the last has closed', () => {
    expect(step([scene({ status: 'RESOLVED', sceneResolutionText: 'They went home.' })])).toMatchObject({ line: 'The last scene has closed.', detail: 'They went home.' })
  })
  it('quotes the story without the marks between turns', () => {
    const told = 'The door shut.\n\n---\n\nThey went home.\n\n---\n\nRain --- at last.'
    expect(step([scene({ status: 'RESOLVED', sceneResolutionText: told })]).detail).toBe('The door shut. They went home. Rain --- at last.')
  })
})

describe('lastWords', () => {
  it('keeps whole sentences from the end', () => {
    const text = `${'Long ago it rained. '.repeat(20)}The rope gives. "Jump," she says, and the water comes up to meet them.`
    const said = lastWords(text)!
    expect(said.length).toBeLessThanOrEqual(200)
    expect(text.endsWith(said)).toBe(true)
    expect(said).toMatch(/^(Long|The)/)
  })
  it('cuts one endless sentence at a word, and has nothing to say of nothing', () => {
    expect(lastWords('and on '.repeat(80))).toMatch(/^\u2026(and|on) /)
    expect(lastWords('  ')).toBeUndefined()
  })
})
