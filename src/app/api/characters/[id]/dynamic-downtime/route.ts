// PLACE IN: src/app/api/characters/[id]/dynamic-downtime/route.ts

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { AIDrivenDowntimeService, DowntimeError } from '@/lib/downtime/ai-downtime-service'
import { z } from 'zod'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { requireCharacterOwner } from '@/lib/db/characterAccess'

const createDynamicActivitySchema = z.object({
  description: z.string().min(1, 'Description is required'),
  campaignContext: z.any().optional(),
  /** Give up what they are doing now for this. */
  instead: z.boolean().optional()
})

// GET /api/characters/[id]/dynamic-downtime - Get character's dynamic activities
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const characterId = params.id
    const ownerCheck = await requireCharacterOwner(user.userId, characterId)
    if ('response' in ownerCheck) return ownerCheck.response

    const { searchParams } = new URL(request.url)
    const includeCompleted = searchParams.get('includeCompleted') === 'true'

    const activities = await prisma.downtimeActivity.findMany({
      where: { 
        characterId,
        ...(includeCompleted ? {} : { status: { not: 'COMPLETED' } })
      },
      include: {
        events: {
          orderBy: { dayNumber: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: 20
    })

    const dynamicActivities = activities.map((activity) => ({
      id: activity.id,
      playerDescription: activity.description, // Original player intent
      summary: activity.summary,
      status: activity.status.toLowerCase(),
      day: activity.currentDay,
      estimatedDays: activity.estimatedDays,
      costs: activity.costs || {},
      outcome: activity.finalOutcome,
      // Days that have not come yet are not theirs to read.
      events: activity.events.filter((event) => event.dayNumber <= activity.currentDay).map((event) => ({
        id: event.id,
        day: event.dayNumber,
        text: event.eventText,
        needsAnswer: event.choices !== null && !event.respondedAt && activity.status === 'ACTIVE',
        response: event.response,
        outcome: event.outcome
      }))
    }))

    return NextResponse.json(dynamicActivities)
  } catch (error) {
    console.error('Error fetching dynamic downtime activities:', error)
    return NextResponse.json(
      { error: 'Failed to fetch activities' },
      { status: 500 }
    )
  }
}

// POST /api/characters/[id]/dynamic-downtime - Create new dynamic activity
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const characterId = params.id
    const body = await request.json()
    const { description, campaignContext, instead } = createDynamicActivitySchema.parse(body)

    const ownerCheck = await requireCharacterOwner(user.userId, characterId)
    if ('response' in ownerCheck) return ownerCheck.response

    // Rate limit + moderation before the AI call — this route sends player
    // free-text to the completion model.
    const rateLimit = await checkRateLimit(user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rateLimit.allowed) {
      return rateLimitExceededResponse(rateLimit)
    }

    const moderation = await moderatePlayerText(description)
    if (moderation.unavailable) {
      return NextResponse.json(
        { error: 'Safety check unavailable right now — please try again in a moment.' },
        { status: 503 }
      )
    }
    if (moderation.flagged) {
      return NextResponse.json(
        { error: `Your activity description was blocked by content moderation (${moderation.categories.join(', ')}). Please rephrase it.` },
        { status: 400 }
      )
    }

    // Use AI to interpret the activity
    const activity = await AIDrivenDowntimeService.createDynamicActivity(
      characterId,
      description,
      campaignContext,
      instead
    )

    return NextResponse.json({
      success: true,
      activity
    }, { status: 201 })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Invalid input', details: error.errors },
        { status: 400 }
      )
    }

    if (error instanceof DowntimeError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error('Error creating dynamic activity:', error)
    return NextResponse.json({ error: 'That could not be started. Try again in a moment.' }, { status: 500 })
  }
}
