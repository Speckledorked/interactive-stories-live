// Painted portraits for player characters and NPCs.
//
// The row's portraitStatus is the state machine, like the campaign banner.
// Two differences from the banner: a player can ask for one, so asking is an
// atomic claim that cannot be repeated to run up a bill; and the text comes
// from a player, so it is moderated first.
//
// Painted without being asked: a character when created, and an NPC when they
// first give the party a quest. Everyone else waits for a button.

import { prisma } from '@/lib/prisma'
import { buildPortraitPrompt, generatePortraitImage, pictureRefused, type PortraitPromptInput } from '@/lib/ai/imageGeneration'
import { plainLooks } from '@/lib/ai/portraitLooks'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { deletePortrait, uploadPortrait } from '@/lib/blob/portraitStorage'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { PORTRAIT_REPAINT_MS, PORTRAIT_STALE_MS, type PortraitKind } from './portraitTypes'

// updateMany throughout: the row may be deleted while the image is painted.

function saveUrl(kind: PortraitKind, id: string, url: string) {
  return kind === 'character'
    ? prisma.character.updateMany({ where: { id }, data: { portraitUrl: url, portraitStatus: 'READY' } })
    : prisma.nPC.updateMany({ where: { id }, data: { portraitUrl: url, portraitStatus: 'READY' } })
}

function saveFailure(kind: PortraitKind, id: string, portraitStatus: 'FAILED' | 'BLOCKED') {
  return kind === 'character'
    ? prisma.character.updateMany({ where: { id }, data: { portraitStatus } })
    : prisma.nPC.updateMany({ where: { id }, data: { portraitStatus } })
}

/** Take on painting one. False when it is already being painted or was finished within the last day. */
export async function claimPortrait(kind: PortraitKind, id: string): Promise<boolean> {
  const now = Date.now()
  const where = {
    id,
    OR: [
      { portraitStatus: { in: ['NONE', 'FAILED', 'BLOCKED'] } },
      { portraitStatus: 'PENDING', portraitRequestedAt: { lt: new Date(now - PORTRAIT_STALE_MS) } },
      { portraitStatus: 'READY', portraitRequestedAt: { lt: new Date(now - PORTRAIT_REPAINT_MS) } },
    ],
  }
  const requestedAt = new Date(now)
  const claimed =
    kind === 'character'
      ? await prisma.character.updateMany({ where, data: { portraitStatus: 'PENDING', portraitRequestedAt: requestedAt } })
      : await prisma.nPC.updateMany({ where, data: { portraitStatus: 'PENDING', portraitRequestedAt: requestedAt } })
  return claimed.count > 0
}

/**
 * Ask for a portrait. Returns false, and spends nothing, when one is already
 * being painted or was finished within the last day.
 */
export async function requestPortrait(kind: PortraitKind, id: string): Promise<boolean> {
  if (!(await claimPortrait(kind, id))) return false
  await kickInternalWorker('/api/internal/generate-portrait', { kind, id }, () => generatePortrait(kind, id))
  return true
}

/** Painted as described; if the provider refuses that, once more from plainer words. */
async function paint(campaignId: string, sitter: PortraitPromptInput) {
  try {
    return await generatePortraitImage(campaignId, buildPortraitPrompt(sitter))
  } catch (error) {
    if (!pictureRefused(error)) throw error
    const looks = await plainLooks(campaignId, sitter)
    if (!looks) throw error
    return generatePortraitImage(campaignId, buildPortraitPrompt({ name: null, pronouns: null, looks, universe: null }))
  }
}

/** Paints and stores one portrait. Never throws; a failure leaves any older portrait in place. */
export async function generatePortrait(kind: PortraitKind, id: string): Promise<'painted' | 'refused' | 'failed'> {
  let refused = false
  const campaign = { select: { universe: true } }
  try {
    const subject =
      kind === 'character'
        ? await prisma.character.findUnique({
            where: { id },
            select: {
              campaignId: true, name: true, pronouns: true, appearance: true, description: true,
              portraitUrl: true, portraitStatus: true, campaign,
            },
          })
        : await prisma.nPC.findUnique({
            where: { id },
            select: {
              campaignId: true, name: true, pronouns: true, description: true,
              portraitUrl: true, portraitStatus: true, campaign,
            },
          })
    if (!subject || subject.portraitStatus !== 'PENDING') return 'failed'

    const looks = ('appearance' in subject && (subject.appearance as string | null)) || subject.description
    const verdict = await moderatePlayerText(`${subject.name}. ${looks ?? ''}`)
    refused = verdict.flagged
    if (verdict.flagged || verdict.unavailable) {
      throw new Error(verdict.flagged ? `Description refused: ${verdict.categories.join(', ')}` : 'Moderation unavailable')
    }

    const { imageBuffer, contentType } = await paint(subject.campaignId, {
      name: subject.name,
      pronouns: subject.pronouns,
      looks,
      universe: subject.campaign.universe,
    })
    const url = await uploadPortrait(kind, id, imageBuffer, contentType)
    await saveUrl(kind, id, url)
    if (subject.portraitUrl) await deletePortrait(subject.portraitUrl)
    return 'painted'
  } catch (error) {
    console.error(`Portrait failed for ${kind} ${id}:`, error)
    refused ||= pictureRefused(error)
    await saveFailure(kind, id, refused ? 'BLOCKED' : 'FAILED').catch(console.error)
    return refused ? 'refused' : 'failed'
  }
}

/**
 * Paint whoever gave the party its current quest, if they have no portrait.
 * At most one per call, and only ever once per NPC: a failed one waits for
 * the button rather than being retried every turn.
 */
export async function paintCurrentQuestGiver(campaignId: string): Promise<void> {
  const quest = await prisma.quest.findFirst({
    where: { campaignId, status: 'ACTIVE' },
    orderBy: { updatedAt: 'desc' },
    select: { givenByNpcId: true },
  })
  if (!quest?.givenByNpcId) return
  const giver = await prisma.nPC.findFirst({
    where: { id: quest.givenByNpcId, campaignId, isDiscovered: true, portraitStatus: 'NONE' },
    select: { id: true },
  })
  if (giver) await requestPortrait('npc', giver.id)
}
