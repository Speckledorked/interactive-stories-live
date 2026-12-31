import { expect, it } from 'vitest'
import { TERRAINS, roadsBetween } from '../worldMap/geography'
import { coverOf, roadsClosed, roughness } from '../terrain'

it('ground nobody has described, or open country, does nothing', () => {
  for (const t of [null, undefined, 'plains', 'coast', 'no such thing']) {
    expect([roughness(t, t), coverOf(t)]).toEqual([1, 1])
    expect(roadsClosed({ weather: 'STORM', weatherSeverity: 2, terrain: t })).toBe(false)
  }
  for (const t of TERRAINS) expect(roughness(t, t)).toBeGreaterThanOrEqual(1)
})

it('rough ground is a longer road between the same two spots', () => {
  const far = (terrain?: string) => roadsBetween([{ id: 'a', x: 0, y: 0, terrain }, { id: 'b', x: 450, y: 0 }])[0].distance
  expect(far()).toBe(3)
  expect(far('mountains')).toBe(5)
})

it('weather shuts the passes before it shuts the plains', () => {
  expect(roadsClosed({ weather: 'STORM', weatherSeverity: 2, terrain: 'mountains' })).toBe(true)
  expect(roadsClosed({ weather: 'CLEAR', weatherSeverity: 5, terrain: 'mountains' })).toBe(false)
  expect(roadsClosed({ weather: 'STORM', weatherSeverity: 3 })).toBe(true)
})
