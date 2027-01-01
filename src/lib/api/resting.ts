// src/lib/api/resting.ts
//
// Refuses work that cannot be done while there is no AI credit, instead of
// letting it come back as a stand-in.

import { NextResponse } from 'next/server'
import { outOfCredit } from '@/lib/ai/providerCredit'

/** A response to send back, or null when MythOS can work. */
export async function refuseWhileResting(whatIsSafe: string): Promise<NextResponse | null> {
  if (!(await outOfCredit())) return null
  return NextResponse.json({ error: `MythOS is resting. ${whatIsSafe} Try again a little later.`, resting: true }, { status: 503 })
}
