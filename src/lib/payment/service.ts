// src/lib/payment/service.ts
// Payment and balance management service

import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'

/**
 * Add funds to a user's account
 * @param userId - The user's ID
 * @param amountInCents - Amount to add in cents (must be positive)
 * @param description - Description of the transaction
 * @param stripeSessionId - The checkout being credited. A session already
 *   credited is left alone and reported as a success with `duplicate: true`.
 * @returns Updated balance
 */
export async function addFunds(
  userId: string,
  amountInCents: number,
  description: string = 'Funds added',
  stripeSessionId?: string
): Promise<{ success: boolean; newBalance: number; duplicate?: boolean; error?: string }> {
  // The minimum purchase is checkout's rule, not the ledger's (see limits.ts).
  if (!(amountInCents > 0)) {
    return {
      success: false,
      newBalance: 0,
      error: 'Amount must be positive'
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // One atomic increment. Reading the balance and writing back a total
      // would erase any scene charge that landed in between.
      const user = await tx.user.update({
        where: { id: userId },
        data: { balance: { increment: amountInCents } },
        select: { balance: true }
      })
      const balanceAfter = user.balance
      const balanceBefore = balanceAfter - amountInCents

      // Create transaction record
      await tx.transaction.create({
        data: {
          userId,
          type: 'CREDIT',
          amount: amountInCents,
          balanceBefore,
          balanceAfter,
          description,
          stripeSessionId
        }
      })

      return { newBalance: balanceAfter }
    })

    return {
      success: true,
      newBalance: result.newBalance
    }
  } catch (error) {
    // The unique index rejected a second row for this session, which also
    // rolled back its increment. Read it back rather than trusting the code.
    if (stripeSessionId && (error as { code?: string })?.code === 'P2002') {
      const existing = await prisma.transaction.findUnique({ where: { stripeSessionId } })
      if (existing) {
        return { success: true, duplicate: true, newBalance: await getUserBalance(userId) }
      }
    }
    console.error('Error adding funds:', error)
    return {
      success: false,
      newBalance: 0,
      error: error instanceof Error ? error.message : 'Unknown error'
    }
  }
}

/**
 * Take up to `amountInCents` from a user, never below zero, inside the
 * caller's transaction. Returns what was actually taken.
 */
export async function chargeUpTo(
  tx: Prisma.TransactionClient,
  userId: string,
  amountInCents: number,
  description: string,
  metadata: Prisma.InputJsonObject
): Promise<number> {
  // Locks the row so a second charge waits and then sees the new balance.
  const rows = await tx.$queryRaw<{ balance: number }[]>`
    SELECT balance FROM "User" WHERE id = ${userId} FOR UPDATE
  `
  const balanceBefore = rows[0]?.balance ?? 0
  const taken = Math.min(balanceBefore, amountInCents)
  if (taken <= 0) return 0

  const balanceAfter = balanceBefore - taken
  await tx.user.update({ where: { id: userId }, data: { balance: balanceAfter } })
  await tx.transaction.create({
    data: { userId, type: 'DEBIT', amount: -taken, balanceBefore, balanceAfter, description, metadata }
  })
  return taken
}

/** Mark a turn as settled for someone who plays free: a line on the ledger for nothing. */
export async function recordFreeTurn(
  tx: Prisma.TransactionClient,
  userId: string,
  description: string,
  metadata: Prisma.InputJsonObject
): Promise<void> {
  const { balance } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { balance: true } })
  await tx.transaction.create({
    data: { userId, type: 'DEBIT', amount: 0, balanceBefore: balance, balanceAfter: balance, description, metadata }
  })
}

/**
 * Check if user has sufficient balance for an operation
 * @param userId - The user's ID
 * @param requiredAmount - Required amount in cents
 * @returns Whether user has sufficient balance
 */
export async function checkBalance(
  userId: string,
  requiredAmount: number
): Promise<{ sufficient: boolean; currentBalance: number }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { balance: true }
  })

  if (!user) {
    return { sufficient: false, currentBalance: 0 }
  }

  return {
    sufficient: user.balance >= requiredAmount,
    currentBalance: user.balance
  }
}

/**
 * Get user's current balance
 * @param userId - The user's ID
 * @returns Current balance in cents
 */
export async function getUserBalance(userId: string): Promise<number> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { balance: true }
  })

  return user?.balance ?? 0
}

/**
 * Get transaction history for a user
 * @param userId - The user's ID
 * @param limit - Maximum number of transactions to return
 * @returns Array of transactions
 */
export async function getTransactionHistory(
  userId: string,
  limit: number = 50
) {
  return await prisma.transaction.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: limit
  })
}

/**
 * Format cents to dollar string
 * @param cents - Amount in cents
 * @returns Formatted string (e.g., "$1.50")
 */
export function formatCurrency(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}
