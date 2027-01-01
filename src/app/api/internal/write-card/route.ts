// Internal worker route: writes the origin card that takes the place of one
// somebody has begun as. Same shared secret as every other worker route,
// never a user token.

import { NextRequest, NextResponse } from 'next/server'
import { replaceCard } from '@/lib/game/takenCards'
import { internalJobSecret } from '@/lib/game/resolutionQueue'

export const maxDuration = 120

export async function POST(request: NextRequest) {
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== internalJobSecret()) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  if (typeof body?.cardId !== 'string' || !body.cardId) {
    return NextResponse.json({ error: 'cardId is required' }, { status: 400 })
  }

  await replaceCard(body.cardId)
  return NextResponse.json({ status: 'done' })
}
