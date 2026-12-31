import { describe, expect, it } from 'vitest'
import { hiddenNames, isWritten, keepOn, namedOn, placeOnPicture, scaleOf, uncovered, type Picture } from '../picture'

const picture: Picture = { width: 1000, height: 800, scale: 1.5, names: [{ name: 'The High Pass', x: 100, y: 200 }] }
const spots = (o: Record<string, [number, number]>) => new Map(Object.entries(o).map(([id, [x, y]]) => [id, { x, y }]))

it('finds a place by the name written on the picture', () => {
  expect(namedOn(picture, 'high pass')).toEqual({ x: 150, y: 300 })
  expect(namedOn(picture, 'Low Pass')).toBeNull()
  expect(isWritten(picture, 'High Pass', { x: 155, y: 300 })).toBe(true)
  expect(isWritten(picture, 'High Pass', { x: 400, y: 300 })).toBe(false)
})

it('is stretched so that neighbours are as far apart as on a drawn map, within reason', () => {
  expect(scaleOf(1000, 800, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], 3)).toBe(1.5)
  expect(scaleOf(1000, 800, [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }], 3)).toBe(4.5)
  expect(scaleOf(1000, 800, [], 9) * 1000).toBeGreaterThanOrEqual(700)
})

describe('placeOnPicture', () => {
  const put = (over: Partial<Parameters<typeof placeOnPicture>[0]>) =>
    placeOnPicture({ ids: ['a', 'b', 'c', 'd'], pins: new Map(), old: new Map(), regionOf: new Map(), picture, ...over })
  const on = (s: { x: number; y: number }) => s.x >= 0 && s.x <= 1500 && s.y >= 0 && s.y <= 1200

  it('leaves what the picture names exactly where it has it, and fits the rest round that', () => {
    const got = put({ pins: spots({ a: [300, 300], b: [900, 300] }), old: spots({ a: [0, 0], b: [100, 0], c: [50, 50] }) })
    expect(got.get('a')).toEqual({ x: 300, y: 300 })
    expect(got.get('c')).toEqual({ x: 600, y: 600 })
    expect([...got.values()].every(on)).toBe(true)
  })
  it('keeps everywhere on the picture and apart, however little is known', () => {
    for (const got of [put({}), put({ old: spots({ a: [0, 0], b: [9000, 0], c: [0, 9000], d: [1, 1] }) }), put({ pins: spots({ a: [5, 5] }), regionOf: new Map([['a', 'N'], ['b', 'N']]) })]) {
      const all = [...got.values()]
      expect(all).toHaveLength(4)
      expect(all.every(on)).toBe(true)
      all.forEach((s, i) => all.slice(i + 1).forEach((o) => expect(Math.hypot(s.x - o.x, s.y - o.y)).toBeGreaterThan(40)))
    }
  })
})

it('keeps a place that is moved on the picture', () => {
  expect(keepOn(picture, { x: -50, y: 5000 })).toEqual({ x: 40, y: 1160 })
})

it('covers all but the ground round places they know, and never a hidden place', () => {
  const known = [{ x: 400, y: 400 }], hidden = [{ x: 560, y: 400 }]
  const { width, height, data } = uncovered(picture, known, hidden)
  const at = (x: number, y: number) => data[Math.floor((y / 1200) * height) * width + Math.floor((x / 1500) * width)]
  expect(at(400, 400)).toBe(255)
  expect(at(320, 400)).toBe(255)
  for (const x of [490, 520, 560, 600]) expect(at(x, 400)).toBe(0)
  expect(at(1200, 900)).toBe(0)
  expect(uncovered(picture, [], hidden).data.every((v) => v === 0)).toBe(true)
})

it('counts a name nobody has found yet as hidden, whether or not the world has it', () => {
  expect(hiddenNames(picture, ['Valehold'])).toEqual([{ x: 150, y: 300 }])
  expect(hiddenNames(picture, ['High Pass'])).toEqual([])
})
