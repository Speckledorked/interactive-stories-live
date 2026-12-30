// Internal worker route for one portrait, invoked by requestPortrait() so
// painting runs in its own invocation. Same shared secret as every other
// worker route, never a user token.

import { NextRequest, NextResponse } from 'next/server'
import { generatePortrait } from '@/lib/game/portraits'
import { internalJobSecret } from '@/lib/game/resolutionQueue'

export const maxDuration = 120

export async function POST(request: NextRequest) {
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== internalJobSecret()) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  const { kind, id } = body ?? {}
  if ((kind !== 'character' && kind !== 'npc') || typeof id !== 'string' || !id) {
    return NextResponse.json({ error: 'kind and id are required' }, { status: 400 })
  }

  await generatePortrait(kind, id)
  return NextResponse.json({ status: 'done' })
}
