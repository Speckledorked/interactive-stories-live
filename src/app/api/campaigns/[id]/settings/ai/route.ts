// src/app/api/campaigns/[id]/settings/ai/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { isPlayStyleKey } from '@/lib/game/playStyles'
import { requireCampaignAdmin } from '@/lib/db/campaignAccess'

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getUser(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const campaignId = params.id
    const body = await request.json()

    // Check if user is admin
    const adminCheck = await requireCampaignAdmin(user.userId, campaignId, 'Only campaign admins can update settings')
    if ('response' in adminCheck) return adminCheck.response

    if (body.playStyle !== undefined && !isPlayStyleKey(body.playStyle)) {
      return NextResponse.json({ error: 'Unknown play style' }, { status: 400 })
    }

    if (body.openingQuest !== undefined && typeof body.openingQuest !== 'boolean') {
      return NextResponse.json({ error: 'openingQuest must be true or false' }, { status: 400 })
    }

    // Update AI settings
    const contentModerationLevel = body.contentModerationLevel === 'strict' ? 'strict' : 'standard'
    const campaign = await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        aiSystemPrompt: body.aiSystemPrompt,
        initialWorldSeed: body.initialWorldSeed,
        contentModerationLevel,
        playStyle: body.playStyle,
        openingQuest: body.openingQuest,
      },
      select: {
        id: true,
        aiSystemPrompt: true,
        initialWorldSeed: true,
        contentModerationLevel: true,
        playStyle: true,
        openingQuest: true,
      },
    })

    return NextResponse.json({ campaign })
  } catch (error) {
    console.error('Update AI settings error:', error)
    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 }
    )
  }
}
