import { describe, expect, it } from 'vitest'
import { readHome } from '../homeWorld'

const request = { title: 'Pallid Reach', worlds: [{ name: 'Earth', places: [] }] }
const place = (over: object = {}) => ({ name: 'Melbourne', description: 'A city.', x: 60, y: 80, size: 'metropolis', terrain: 'coast', ...over })

describe('readHome', () => {
  it('keeps what holds up, under the name the world already goes by', () => {
    const home = readHome({ world: 'earth', places: [place(), place(), place({ name: 'Nowhere', x: 'far' }), place({ name: 'Dawn', y: 400, terrain: 'lava', size: 'huge' })] }, request)!
    expect(home.world).toBe('Earth')
    expect(home.places.map((p) => [p.name, p.y, p.terrain])).toEqual([['Melbourne', 80, 'coast'], ['Dawn', 100, null]])
    expect(home.places[0].population).toBeGreaterThan(home.places[1].population)
  })
  it('does not take where the story finds them for home', () => {
    const raw = { world: 'Earth', places: [place(), place({ name: 'Greenstone' })] }
    const character = { startsAt: 'Greenstone' }
    expect(readHome(raw, { ...request, character })!.places).toHaveLength(1)
    expect(readHome({ ...raw, starts_there: true }, { ...request, character })!.places).toHaveLength(2)
  })
  it('tells "from here after all" from an answer that is no use', () => {
    expect(readHome({ world: null }, request)).toEqual({ world: null, places: [], startsThere: false })
    expect(readHome({ world: 'Pallid Reach', places: [place()] }, request)!.world).toBeNull()
    for (const raw of [null, {}, 'x', { world: 'Mars', places: [] }]) expect(readHome(raw, request)).toBeNull()
  })
})
