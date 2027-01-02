import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    scene: { findUnique: vi.fn() },
    playerAction: { findMany: vi.fn() },
    diceRoll: { findMany: vi.fn() },
  },
}))

import { prisma } from '@/lib/prisma'
import { rollsShownFor } from '../rollsShown'

const db = prisma as any

beforeEach(() => {
  vi.clearAllMocks()
  db.scene.findUnique.mockResolvedValue({ campaignId: 'camp1' })
  db.playerAction.findMany.mockResolvedValue([
    { rollMade: 'r-old', exchangeNumber: 1 },
    { rollMade: 'r-new', exchangeNumber: 2 },
  ])
  db.diceRoll.findMany.mockImplementation(async ({ where }: any) => {
    if (where.rollType === 'death_save') return []
    return [{
      id: 'r-new', rollType: 'move', dice: [5, 4], modifier: 1, total: 10, outcome: 'strongHit',
      receipt: null, description: null, isSecret: false, userId: 'u1', character: { name: 'Kess' },
    }]
  })
})

describe('rollsShownFor', () => {
  it('returns nothing when the scene is not in this campaign', async () => {
    db.scene.findUnique.mockResolvedValue({ campaignId: 'other' })
    expect(await rollsShownFor('camp1', 'scene1', { userId: 'u1', role: 'PLAYER' })).toBeNull()
  })

  it('reads only the latest exchange, from the persisted rows', async () => {
    const rolls = await rollsShownFor('camp1', 'scene1', { userId: 'u1', role: 'PLAYER' })
    expect(db.diceRoll.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['r-new'] } }),
    }))
    expect(rolls).toEqual([expect.objectContaining({ id: 'r-new', dice: [5, 4], band: 'full' })])
  })

  it('hides a secret roll from everybody but the one who made it', async () => {
    db.diceRoll.findMany.mockImplementation(async ({ where }: any) => {
      if (where.rollType === 'death_save') return []
      return [{
        id: 'r-new', rollType: 'move', dice: [5, 4], modifier: 1, total: 10, outcome: 'strongHit',
        receipt: null, description: null, isSecret: true, userId: 'u1', character: { name: 'Kess' },
      }]
    })
    expect(await rollsShownFor('camp1', 'scene1', { userId: 'u2', role: 'PLAYER' })).toEqual([])
    expect(await rollsShownFor('camp1', 'scene1', { userId: 'u1', role: 'PLAYER' })).toHaveLength(1)
  })
})
