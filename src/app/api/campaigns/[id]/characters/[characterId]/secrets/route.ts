// What a character is hiding, and what they have found out about others.
//
// Owner-scoped like ../knowledge, and stricter for writing: only the player
// whose character it is may add or take back a secret of theirs.

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { secretsForPlayer } from '@/lib/game/secrets'
import { holdsForPlayer } from '@/lib/game/leverage'
import { liesCaughtBy } from '@/lib/game/lies'

type Params = { params: { id: string; characterId: string } }

const MAX_TEXT = 300
const MAX_IDENTITY = 120
/** Every one of these goes to the storyteller, so there is a limit to them. */
const MOST_OF_YOUR_OWN = 5

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

async function sheet(characterId: string) {
  const [secrets, lies, holds] = await Promise.all([secretsForPlayer(characterId), liesCaughtBy(characterId), holdsForPlayer(characterId)])
  return { ...secrets, lies, holds }
}

async function open(request: NextRequest, { params }: Params, writing: boolean) {
  const user = await getUser(request)
  if (!user) return { refusal: refuse('Unauthorized', 401) }
  const membership = await getCampaignMembership(user.userId, params.id)
  if (!membership) return { refusal: refuse('You are not a member of this campaign', 403) }
  const character = await prisma.character.findUnique({
    where: { id: params.characterId },
    select: { id: true, userId: true, campaignId: true },
  })
  if (!character || character.campaignId !== params.id) return { refusal: refuse('Character not found', 404) }
  if (character.userId !== user.userId && (writing || !isCampaignAdmin(membership.role))) {
    return { refusal: refuse("Another character's secrets are not yours to see", 403) }
  }
  return { character }
}

export async function GET(request: NextRequest, context: Params) {
  try {
    const { refusal, character } = await open(request, context, false)
    if (refusal) return refusal
    return NextResponse.json(await sheet(character.id))
  } catch (error) {
    console.error('Get secrets error:', error)
    return refuse('Could not load secrets', 500)
  }
}

export async function POST(request: NextRequest, context: Params) {
  try {
    const { refusal, character } = await open(request, context, true)
    if (refusal) return refusal
    const body = await request.json().catch(() => null)
    const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
    const content = text(body?.text)
    const trueIdentity = text(body?.trueIdentity)
    if (!content) return refuse('Say what the secret is', 400)
    if (content.length > MAX_TEXT) return refuse(`Keep it under ${MAX_TEXT} characters`, 400)
    if (trueIdentity.length > MAX_IDENTITY) return refuse(`Keep the name under ${MAX_IDENTITY} characters`, 400)

    const held = await prisma.secret.count({ where: { characterId: character.id, exposedTurn: null } })
    if (held >= MOST_OF_YOUR_OWN) return refuse('That is as many secrets as one person can keep', 409)

    const meta = await prisma.worldMeta.findUnique({ where: { campaignId: character.campaignId }, select: { simulationTurn: true } })
    const turn = meta?.simulationTurn ?? 0
    await prisma.secret.create({
      data: {
        campaignId: character.campaignId, characterId: character.id, content, trueIdentity: trueIdentity || null, turnCreated: turn,
        knowers: { create: { characterId: character.id, subjectAware: true, turnLearned: turn } },
      },
    })
    return NextResponse.json(await sheet(character.id), { status: 201 })
  } catch (error) {
    console.error('Add secret error:', error)
    return refuse('Could not save that', 500)
  }
}

export async function DELETE(request: NextRequest, context: Params) {
  try {
    const { refusal, character } = await open(request, context, true)
    if (refusal) return refusal
    const id = request.nextUrl.searchParams.get('secretId')
    if (!id) return refuse('Which secret?', 400)
    // What they have told somebody cannot be unsaid. Somebody knowing it
    // behind their back does not stop them, and is not given away here.
    const { count } = await prisma.secret.deleteMany({
      where: {
        id, characterId: character.id, exposedTurn: null,
        knowers: { none: { subjectAware: true, suspects: false, OR: [{ npcId: { not: null } }, { characterId: { not: character.id } }] } },
      },
    })
    if (count === 0) return refuse('That one is part of the story now', 409)
    return NextResponse.json(await sheet(character.id))
  } catch (error) {
    console.error('Remove secret error:', error)
    return refuse('Could not remove that', 500)
  }
}
