// The factions a character leads, and what their player decides for them.
//
// Read by the player and by campaign admins. Decided by the player alone:
// an admin who wants a faction changed has the admin page.

import { NextRequest, NextResponse } from 'next/server'
import { FactionGoal, FactionLawKind } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { ANSWER_MEANS } from '@/lib/game/laws'
import { RuleError } from '@/lib/game/rule'
import { decide, factionsLedBy, type Decision } from '@/lib/game/ruleFromPage'

type Params = { params: { id: string; characterId: string } }

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })
const has = (options: object, value: unknown): boolean => typeof value === 'string' && Object.prototype.hasOwnProperty.call(options, value)

async function open(request: NextRequest, { params }: Params, deciding: boolean) {
  const user = await getUser(request)
  if (!user) return { refusal: refuse('Unauthorized', 401) }
  const membership = await getCampaignMembership(user.userId, params.id)
  if (!membership) return { refusal: refuse('You are not a member of this campaign', 403) }
  const character = await prisma.character.findUnique({
    where: { id: params.characterId },
    select: { id: true, name: true, userId: true, campaignId: true, isAlive: true },
  })
  if (!character || character.campaignId !== params.id) return { refusal: refuse('Character not found', 404) }
  const yours = character.userId === user.userId
  if (!yours && (deciding || !isCampaignAdmin(membership.role))) return { refusal: refuse('Only their player can see to that', 403) }
  return { character, yours }
}

export async function GET(request: NextRequest, context: Params) {
  try {
    const { refusal, character, yours } = await open(request, context, false)
    if (refusal) return refusal
    return NextResponse.json({ factions: await factionsLedBy(character.id, yours) })
  } catch (error) {
    console.error('Get faction rule error:', error)
    return refuse('Could not load your faction', 500)
  }
}

/** One of: { goal }, { law, enact }, { matterId, answer }. */
export async function POST(request: NextRequest, context: Params) {
  try {
    const { refusal, character } = await open(request, context, true)
    if (refusal) return refusal
    const body = await request.json().catch(() => null)
    const setsGoal = has(FactionGoal, body?.goal)
    const setsLaw = has(FactionLawKind, body?.law) && typeof body.enact === 'boolean'
    const answers = typeof body?.matterId === 'string' && has(ANSWER_MEANS, body.answer)
    if (typeof body?.factionId !== 'string' || [setsGoal, setsLaw, answers].filter(Boolean).length !== 1) return refuse('Decide one thing at a time', 400)

    const decision: Decision = setsLaw
      ? { law: body.law, enact: body.enact }
      : answers ? { matterId: body.matterId, answer: body.answer } : { goal: body.goal }
    const news = await decide(character, body.factionId, decision)
    return NextResponse.json({ factions: await factionsLedBy(character.id, true), news })
  } catch (error) {
    if (error instanceof RuleError) return refuse(error.message, 409)
    console.error('Faction rule error:', error)
    return refuse('Could not do that', 500)
  }
}
