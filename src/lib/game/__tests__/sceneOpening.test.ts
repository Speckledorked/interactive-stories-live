import { describe, expect, it } from 'vitest'
import { entranceGuidance, newcomerOpening, splitPlace } from '../sceneOpening'

describe('the place an opening names', () => {
  it.each([
    ['Rain.\n\nPLACE: The Docks', 'The Docks'],
    ['Rain.\n**PLACE:** The Docks', 'The Docks'],
    ['Rain.\n**PLACE: "The Docks".**\n', 'The Docks'],
    ['Rain.\nplace: St. Ives', 'St. Ives'],
  ])('is read from the last line and kept from players: %j', (written, place) => {
    expect(splitPlace(written)).toEqual({ text: 'Rain.', place })
  })
  it('leaves the prose alone when there is none', () => {
    expect(splitPlace('This is no place: run.\nShe ran.')).toEqual({ text: 'This is no place: run.\nShe ran.', place: null })
    expect(splitPlace('Out of place: nothing.').place).toBeNull()
    expect(splitPlace('Rain.\nPLACE:')).toEqual({ text: 'Rain.', place: null })
    expect(splitPlace('PLACE: The Docks').text).toBe('PLACE: The Docks')
  })
})

describe('bringing somebody in', () => {
  it('says nothing when nobody is arriving', () => {
    expect([entranceGuidance([]), newcomerOpening([])]).toEqual(['', ''])
  })
  it('names who, and where they were if that is known', () => {
    const told = entranceGuidance([{ name: 'Bo', from: 'The Mill', how: 'new' }, { name: 'Cy', from: null, how: 'back' }])
    expect(told).toContain('- Bo: new to the story, last at The Mill\n- Cy: back after some time away\n')
  })
})
