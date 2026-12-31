import { describe, it, expect } from 'vitest'
import { NotificationType } from '@prisma/client'
import { NOTIFICATION_KINDS, dayHeading, typesOfKind } from '../views'

it('files every type under exactly one kind', () => {
  const filed = NOTIFICATION_KINDS.flatMap(typesOfKind)
  expect([...filed].sort()).toEqual(Object.values(NotificationType).sort())
})

describe('dayHeading', () => {
  const now = new Date(2026, 11, 31, 9, 0)

  it.each([
    [new Date(2026, 11, 31, 0, 5), 'Today'],
    // Ten hours ago, but the day before.
    [new Date(2026, 11, 30, 23, 0), 'Yesterday'],
    [new Date(2026, 11, 26, 12, 0), 'Earlier this week'],
  ])('%s is %s', (date, heading) => {
    expect(dayHeading(date, now)).toBe(heading)
  })

  it('names the month after that, and the year once it differs', () => {
    expect(dayHeading(new Date(2026, 10, 2), now)).toMatch(/November/)
    expect(dayHeading(new Date(2026, 10, 2), now)).not.toMatch(/2026/)
    expect(dayHeading(new Date(2025, 10, 2), now)).toMatch(/2025/)
  })
})
