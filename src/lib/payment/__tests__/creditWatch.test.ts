import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: { notification: { findFirst: vi.fn() } } }))
vi.mock('@/lib/ai/providerCredit', () => ({ creditLeft: vi.fn(), outOfCredit: vi.fn().mockResolvedValue(false) }))
vi.mock('@/lib/auth/platformAdmin', () => ({ platformAdminIds: vi.fn() }))
const createNotification = vi.hoisted(() => vi.fn())
vi.mock('@/lib/notifications/notification-service', () => ({ NotificationService: { createNotification } }))

import { prisma } from '@/lib/prisma'
import { creditLeft } from '@/lib/ai/providerCredit'
import { platformAdminIds } from '@/lib/auth/platformAdmin'
import { creditAlert, watchCredit, LOW_CREDIT_DOLLARS } from '../creditWatch'

beforeEach(() => {
  vi.clearAllMocks()
  ;(platformAdminIds as any).mockResolvedValue(['owner'])
  ;(prisma as any).notification.findFirst.mockResolvedValue(null)
})

describe('creditAlert', () => {
  it('says nothing when there is plenty, or no way to know', () => {
    expect(creditAlert(LOW_CREDIT_DOLLARS + 0.01, false)).toBeNull()
    expect(creditAlert(null, false)).toBeNull()
  })
  it('tells low from gone', () => {
    expect(creditAlert(1.5, false)?.message).toContain('$1.50')
    expect(creditAlert(-0.05, true)?.title).toBe('AI credit has run out')
  })
})

describe('watchCredit', () => {
  it('tells whoever runs the site', async () => {
    ;(creditLeft as any).mockResolvedValue(1)
    await watchCredit()
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'owner', type: 'PLATFORM_ALERT', priority: 'URGENT', title: 'AI credit is running low' })
    )
  })
  it('does not say it again the same day', async () => {
    ;(creditLeft as any).mockResolvedValue(1)
    ;(prisma as any).notification.findFirst.mockResolvedValue({ id: 'n1' })
    await watchCredit()
    expect(createNotification).not.toHaveBeenCalled()
  })
  it('never throws into the turn it follows', async () => {
    ;(creditLeft as any).mockRejectedValue(new Error('down'))
    await expect(watchCredit()).resolves.toBeUndefined()
  })
})
