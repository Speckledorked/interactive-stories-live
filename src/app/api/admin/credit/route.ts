// src/app/api/admin/credit/route.ts
// POST /api/admin/credit - give a player credit without charging anyone.
// Platform admins only.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { isPlatformAdminEmail } from '@/lib/auth/platformAdmin'
import { addFunds, formatCurrency } from '@/lib/payment/service'
import { prisma } from '@/lib/prisma'
import { handleRouteError } from '@/lib/api/errors'

const MAX_GIFT_CENTS = 10_000

export async function POST(request: NextRequest) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isPlatformAdminEmail(user.email)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    const { userId, dollars } = await request.json()
    const cents = typeof dollars === 'number' ? Math.round(dollars * 100) : NaN
    if (!(cents >= 1 && cents <= MAX_GIFT_CENTS)) {
      return NextResponse.json({ error: `Enter an amount up to ${formatCurrency(MAX_GIFT_CENTS)}.` }, { status: 400 })
    }
    const player = typeof userId === 'string'
      ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
      : null
    if (!player) return NextResponse.json({ error: 'Player not found' }, { status: 404 })

    const result = await addFunds(player.id, cents, 'A gift from MythOS')
    if (!result.success) return NextResponse.json({ error: 'Could not add the credit' }, { status: 500 })
    return NextResponse.json({ balanceCents: result.newBalance })
  } catch (error) {
    return handleRouteError(error, 'Give credit error', 'Could not add the credit')
  }
}
