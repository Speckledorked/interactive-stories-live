// src/lib/payment/__tests__/addFunds.liveDb.test.ts
//
// Stripe may send one payment event twice, sometimes at the same moment. Only
// the real unique index can prove the second one is refused.
//
//   RUN_DB_TESTS=1 npx vitest run addFunds.liveDb

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addFunds } from '../service'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('addFunds — real database', () => {
  const prisma = new PrismaClient()
  const stamp = `cs_test_${Date.now()}`
  let userId: string

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `${stamp}@example.com` } })).id
  })

  afterAll(async () => {
    await prisma.transaction.deleteMany({ where: { userId } })
    await prisma.user.delete({ where: { id: userId } })
    await prisma.$disconnect()
  })

  const state = async () => ({
    balance: (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).balance,
    rows: await prisma.transaction.count({ where: { userId } }),
  })

  it('credits a checkout once, however many times it is delivered', async () => {
    const results = await Promise.all([1, 2, 3].map(() => addFunds(userId, 500, 'top-up', `${stamp}_a`)))
    expect(results.every(r => r.success)).toBe(true)
    expect(results.filter(r => r.duplicate)).toHaveLength(2)
    expect(await state()).toEqual({ balance: 500, rows: 1 })
  })

  it('still credits separate checkouts, and credits with no checkout', async () => {
    await addFunds(userId, 500, 'top-up', `${stamp}_b`)
    await addFunds(userId, 100, 'gift')
    await addFunds(userId, 100, 'gift')
    expect(await state()).toEqual({ balance: 1200, rows: 4 })
  })
})
