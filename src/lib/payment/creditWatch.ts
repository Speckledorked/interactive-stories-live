// src/lib/payment/creditWatch.ts
//
// Tells whoever runs the site that the AI credit is low or gone, before the
// players do.

import { prisma } from '@/lib/prisma'
import { creditLeft, outOfCredit } from '@/lib/ai/providerCredit'
import { platformAdminIds } from '@/lib/auth/platformAdmin'

// Roughly fifty turns: time to notice and add more.
export const LOW_CREDIT_DOLLARS = 3
const REPEAT_AFTER_MS = 24 * 60 * 60 * 1000

/** Pure: what there is to say about this much credit, if anything. */
export function creditAlert(dollars: number | null, out: boolean): { title: string; message: string } | null {
  if (out) {
    return {
      title: 'AI credit has run out',
      message: 'New turns are being saved, not answered. Add credit in Vercel under AI Gateway and they go through by themselves.',
    }
  }
  if (dollars === null || dollars > LOW_CREDIT_DOLLARS) return null
  return {
    title: 'AI credit is running low',
    message: `$${dollars.toFixed(2)} is left in Vercel under AI Gateway. At zero, turns are saved but not answered until you add more.`,
  }
}

/** At most one of each alert a day per admin. Never throws. */
export async function watchCredit(): Promise<void> {
  try {
    const alert = creditAlert(await creditLeft(), await outOfCredit())
    if (!alert) return
    for (const userId of await platformAdminIds()) {
      const told = await prisma.notification.findFirst({
        where: { userId, type: 'PLATFORM_ALERT', title: alert.title, createdAt: { gte: new Date(Date.now() - REPEAT_AFTER_MS) } },
        select: { id: true },
      })
      if (told) continue
      const { NotificationService } = await import('@/lib/notifications/notification-service')
      await NotificationService.createNotification({
        ...alert, userId, type: 'PLATFORM_ALERT', priority: 'URGENT', actionUrl: '/admin/analytics',
      })
    }
  } catch (error) {
    console.error('Credit watch failed (non-critical):', error)
  }
}
