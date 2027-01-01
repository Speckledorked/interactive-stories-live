// src/app/api/admin/analytics/route.ts
// #12 alpha instrumentation — platform-wide funnel/retention dashboard
// data, plus a glance at globally stuck jobs. Gated by PLATFORM_ADMIN_EMAILS
// (lib/auth/platformAdmin.ts), not campaign membership — this is the
// operator's view across every campaign, not any one GM's.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { creditLeft, forgetCredit, outOfCredit } from '@/lib/ai/providerCredit'
import { resumeSavedTurns } from '@/lib/game/resolutionQueue'
import { isPlatformAdminEmail } from '@/lib/auth/platformAdmin'
import { prisma } from '@/lib/prisma'
import { getFunnelCounts, getWorldCreationLeak, getCreationPathSplit, getMoneyFunnel, getSignupsByDay, getRetentionByCohortWeek, getUserCampaignListing, getCampaignCostSummary, getAICostByDay } from '@/lib/analytics/events'

export async function GET(request: NextRequest) {
  const user = await getUser(request)
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isPlatformAdminEmail(user.email)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  }

  const [funnel, worldLeak, creationPaths, signupsByDay, retention, stuckResolutionJobs, stuckLoreJobs, users, campaignCosts, aiCostByDay, money] = await Promise.all([
    getFunnelCounts(),
    // #508: the two things the funnel alone could not answer — whether a
    // missing world was our failure, and which creation path people take.
    getWorldCreationLeak(),
    getCreationPathSplit(),
    getSignupsByDay(30),
    getRetentionByCohortWeek(8),
    prisma.resolutionJob.findMany({
      where: { OR: [{ alertedStuckAt: { not: null } }, { status: 'FAILED', lastError: { contains: 'Abandoned' } }] },
      select: { id: true, campaignId: true, sceneId: true, status: true, lastError: true, updatedAt: true, alertedStuckAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    }),
    prisma.loreImportJob.findMany({
      where: { OR: [{ alertedStuckAt: { not: null } }, { status: 'FAILED', lastError: { contains: 'Abandoned' } }] },
      select: { id: true, campaignId: true, sourceType: true, status: true, lastError: true, updatedAt: true, alertedStuckAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    }),
    getUserCampaignListing(),
    getCampaignCostSummary(),
    getAICostByDay(30),
    getMoneyFunnel(),
  ])

  // Looking here is usually what follows adding credit, so read it afresh and
  // let anything that was waiting go through.
  forgetCredit()
  const aiCreditDollars = await creditLeft()
  const aiResting = await outOfCredit()
  await resumeSavedTurns()

  return NextResponse.json({ aiCreditDollars, aiResting, funnel, worldLeak, creationPaths, signupsByDay, retention, stuckResolutionJobs, stuckLoreJobs, users, campaignCosts, aiCostByDay, money })
}
