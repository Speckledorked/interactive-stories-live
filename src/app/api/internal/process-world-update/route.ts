// Internal worker route: one step of a world update to a run. Shared internal
// secret, never a user token.

import { NextRequest, NextResponse } from 'next/server'
import { internalJobSecret } from '@/lib/game/resolutionQueue'
import { processWorldUpdate, sweepGloballyStuckWorldUpdates } from '@/lib/game/worldUpdate/queue'

export const maxDuration = 300

export async function POST(request: NextRequest) {
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== internalJobSecret()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { jobId } = (await request.json().catch(() => null)) ?? {}
  if (!jobId || typeof jobId !== 'string') return NextResponse.json({ error: 'jobId is required' }, { status: 400 })

  const status = await processWorldUpdate(jobId)
  await sweepGloballyStuckWorldUpdates()
  return NextResponse.json({ status })
}
