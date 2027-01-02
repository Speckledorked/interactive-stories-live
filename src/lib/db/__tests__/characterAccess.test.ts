import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    character: { findUnique: vi.fn() },
    campaignMembership: { findUnique: vi.fn() },
    downtimeEvent: { findUnique: vi.fn() },
  },
}))

import { prisma } from '@/lib/prisma'
import { requireCharacterOwner, requireDowntimeEventOwner } from '../characterAccess'

const db = prisma as any
const status = (result: any) => result.response?.status ?? 200

beforeEach(() => {
  vi.clearAllMocks()
  db.character.findUnique.mockResolvedValue({ id: 'c1', userId: 'u1', campaignId: 'camp1' })
  db.campaignMembership.findUnique.mockResolvedValue({ role: 'PLAYER' })
  db.downtimeEvent.findUnique.mockResolvedValue({ activity: { characterId: 'c1' } })
})

describe('requireCharacterOwner', () => {
  it('lets a member play their own character', async () => {
    expect(status(await requireCharacterOwner('u1', 'c1'))).toBe(200)
    expect(status(await requireCharacterOwner('u1', 'c1', 'camp1'))).toBe(200)
  })

  it("refuses somebody else's character, and one from another campaign", async () => {
    expect(status(await requireCharacterOwner('u2', 'c1'))).toBe(403)
    expect(status(await requireCharacterOwner('u1', 'c1', 'camp2'))).toBe(403)
  })

  it('refuses a character whose player has left the campaign, downtime included', async () => {
    db.campaignMembership.findUnique.mockResolvedValue(null)
    expect(status(await requireCharacterOwner('u1', 'c1'))).toBe(403)
    expect(status(await requireDowntimeEventOwner('u1', 'e1'))).toBe(403)
    expect(db.campaignMembership.findUnique).toHaveBeenCalledWith({
      where: { userId_campaignId: { userId: 'u1', campaignId: 'camp1' } },
    })
  })
})
