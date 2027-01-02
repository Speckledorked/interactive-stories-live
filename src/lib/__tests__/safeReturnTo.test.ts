import { describe, it, expect } from 'vitest'
import { safeReturnTo } from '../safeReturnTo'

describe('safeReturnTo', () => {
  it.each(['/campaigns', '/join/abc', '/worlds/x?a=1#b'])('keeps %s', (to) => {
    expect(safeReturnTo(to)).toBe(to)
  })

  it.each([null, '', 'campaigns', 'https://evil.example', 'javascript:alert(1)', '//evil.example', '/\\evil.example', '/\t/evil.example', '\\/evil.example'])(
    'refuses %j', (to) => {
      expect(safeReturnTo(to)).toBeNull()
    })
})
