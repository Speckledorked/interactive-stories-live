import { describe, it, expect } from 'vitest'
import { isNamedIn, tidyVoice, voicesHere, MAX_VOICE } from '../voices'

const person = (id: string, name: string, over: object = {}) =>
  ({ id, name, voice: `voice of ${id}`, isAlive: true, isDiscovered: true, ...over })

describe('isNamedIn', () => {
  it('knows somebody by their full name or their own last one', () => {
    expect(isNamedIn('Captain Rusk', 'Rusk spits.')).toBe(true)
    expect(isNamedIn('Captain Rusk', 'the captain rusks nothing')).toBe(false)
    expect(isNamedIn('Oren', "Oren's hand moves.")).toBe(true)
    expect(isNamedIn('Oren', 'Orenville burns.')).toBe(false)
  })
  it('does not take a common word for a name', () => {
    expect(isNamedIn('The Guard', 'A Guard passes.')).toBe(false)
    expect(isNamedIn('Tavern keeper', 'A keeper of bees.')).toBe(false)
  })
})

describe('voicesHere', () => {
  it('puts whoever the scene named first, however minor', () => {
    const cast = [person('lord', 'Lord Vale'), person('boy', 'Pip'), person('far', 'Senna')]
    expect(voicesHere(cast, [{ id: 'lord' }], 'Pip looks up.')).toEqual(['Pip: voice of boy', 'Lord Vale: voice of lord'])
  })
  it('leaves out the dead, the unmet and the voiceless', () => {
    const cast = [person('a', 'Ansel', { isAlive: false }), person('b', 'Berit', { isDiscovered: false }), person('c', 'Cole', { voice: null })]
    expect(voicesHere(cast, cast, 'Ansel, Berit and Cole')).toEqual([])
  })
})

describe('tidyVoice', () => {
  it('stores one short line or nothing', () => {
    expect(tidyVoice('  Clipped.\n  Never asks twice. ')).toBe('Clipped. Never asks twice.')
    expect(tidyVoice('x'.repeat(900))).toHaveLength(MAX_VOICE)
    expect(tidyVoice('   ')).toBeNull()
    expect(tidyVoice({ voice: 'x' })).toBeNull()
  })
})
