// How things stand with the factions a character leads, for their player and
// campaign admins, and the letters that player writes to them. Orders are given
// in a scene or in a letter; neither is carried out here.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { AI_ACTION_LIMIT, checkRateLimit, rateLimitExceededResponse } from '@/lib/rateLimit'
import { factionsLedBy } from '@/lib/game/factionAccount'
import { LONGEST_LETTER, sendLetter } from '@/lib/game/missives'
import { RuleError } from '@/lib/game/rule'

type Context = { params: { id: string; characterId: string } }
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

async function admit(request: NextRequest, { params }: Context) {
  const user = await getUser(request)
  if (!user) return refuse('Unauthorized', 401)
  const membership = await getCampaignMembership(user.userId, params.id)
  if (!membership) return refuse('You are not a member of this campaign', 403)
  const character = await prisma.character.findUnique({
    where: { id: params.characterId }, select: { id: true, userId: true, campaignId: true, locationId: true, isAlive: true },
  })
  if (!character || character.campaignId !== params.id) return refuse('Character not found', 404)
  return { user, membership, character, yours: character.userId === user.userId }
}

const account = async (characterId: string, yours: boolean) => NextResponse.json({ yours, factions: await factionsLedBy(characterId) })

export async function GET(request: NextRequest, context: Context) {
  try {
    const who = await admit(request, context)
    if (who instanceof NextResponse) return who
    if (!who.yours && !isCampaignAdmin(who.membership.role)) return refuse('Only their player can see that', 403)
    return await account(who.character.id, who.yours)
  } catch (error) {
    console.error('Get faction rule error:', error)
    return refuse('Could not load your faction', 500)
  }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const who = await admit(request, context)
    if (who instanceof NextResponse) return who
    if (!who.yours) return refuse('Only their player can write for them', 403)
    if (!who.character.isAlive) return refuse('The dead write no letters', 400)
    const body = await request.json().catch(() => null)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (typeof body?.factionId !== 'string' || !text) return refuse('Write something first', 400)
    if (text.length > LONGEST_LETTER) return refuse('That is more than one rider can carry. Shorten it', 400)

    const rate = await checkRateLimit(who.user.userId, AI_ACTION_LIMIT.bucket, AI_ACTION_LIMIT.limit, AI_ACTION_LIMIT.windowSeconds)
    if (!rate.allowed) return rateLimitExceededResponse(rate)
    const campaign = await prisma.campaign.findUnique({ where: { id: context.params.id }, select: { contentModerationLevel: true } })
    const checked = await moderatePlayerText(text, campaign?.contentModerationLevel === 'strict' ? 'strict' : 'standard')
    if (checked.unavailable) return refuse('Safety check unavailable right now. Try again in a moment', 503)
    if (checked.flagged) return refuse(`Your letter was blocked by content moderation (${checked.categories.join(', ')}). Please rephrase it`, 400)

    await sendLetter(who.character, body.factionId, text)
    return await account(who.character.id, true)
  } catch (error) {
    if (error instanceof RuleError) return refuse(error.message, 409)
    console.error('Send letter error:', error)
    return refuse('Could not send your letter', 500)
  }
}
