// Telling a player who leads a faction what its people have put to them, and
// telling them when they no longer lead it.
//
// Best effort, after the turn: nothing in the simulation waits on it.

import { prisma } from '@/lib/prisma'
import { describePetition } from '@/lib/game/laws'
import type { WorldChange } from '@/lib/game/tick/types'
import { NotificationService } from './notification-service'

const OF_WAR: Record<string, string> = {
  warDeclared: 'You are at war', warJoined: 'A new enemy', warLeft: 'An ally has gone home',
  peaceOffered: 'They offer peace', peaceRefused: 'No peace yet', peaceMade: 'The war is over',
  pactOffered: 'You have an offer', pactRefused: 'They said no', pactMade: 'Sworn', pactKept: 'Their word was good',
  pactCalled: 'You are called on', pactBroken: 'They broke their word',
}
const ASKS: Record<string, string> = {
  peaceOffered: ' is waiting for your answer. Give it in a scene.', pactOffered: ' is waiting for your answer. Give it in a scene, or by letter.',
  pactCalled: ' gave its word. Go to war beside them, or it is broken, and people will hear of it.',
}

const QUIET = ['peaceRefused', 'pactRefused', 'pactMade', 'pactKept']

/** Tell players who lead a faction in it what somebody else has decided about
 *  their war. `by` is whoever decided, who does not need telling. In a world
 *  turn, a player breaks a pact only by saying nothing, and is told so. */
export async function tellOfWar(campaignId: string, changes: WorldChange[], by?: string, worldTurn = false): Promise<void> {
  const bySilence = (c: WorldChange) => worldTurn && c.field === 'pactBroken'
  const news = changes.filter((c) => c.entityType === 'FACTION' && c.field in OF_WAR)
  if (news.length === 0) return
  try {
    const led = await prisma.faction.findMany({
      where: { campaignId, id: { in: news.flatMap((c) => [...(c.relatedIds ?? []), ...(bySilence(c) ? [c.entityId] : [])]) }, leaderCharacterId: { not: null } },
      select: { id: true, name: true, leaderCharacter: { select: { id: true, userId: true } } },
    })
    for (const change of news) {
      for (const f of led) {
        const ours = change.entityId === f.id && bySilence(change)
        if (!ours && (!change.relatedIds?.includes(f.id) || change.entityId === f.id || f.leaderCharacter!.id === by)) continue
        const helping = change.field === 'warJoined' && change.relatedIds?.[0] === f.id
        await NotificationService.createNotification({
          type: 'WORLD_EVENT', userId: f.leaderCharacter!.userId, campaignId, priority: QUIET.includes(change.field) ? 'NORMAL' : 'HIGH',
          title: ours ? 'Your word is broken' : helping ? 'A new ally' : OF_WAR[change.field],
          message: `${change.reason}.${change.field in ASKS ? ` ${f.name}${ASKS[change.field]}` : ''}`,
          actionUrl: `/campaigns/${campaignId}/characters/${f.leaderCharacter!.id}#faction`,
        })
      }
    }
  } catch (error) {
    console.error('⚠️ Could not tell faction leaders about their war (non-critical):', error)
  }
}

/** An order a player gave in a scene that could not be carried out. */
export async function tellOfRefusals(campaignId: string, refused: Array<{ characterId: string; faction: string; why: string }>): Promise<void> {
  if (refused.length === 0) return
  try {
    const leaders = await prisma.character.findMany({ where: { campaignId, id: { in: refused.map((r) => r.characterId) } }, select: { id: true, userId: true } })
    for (const { characterId, faction, why } of refused) {
      const leader = leaders.find((l) => l.id === characterId)
      if (!leader) continue
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: leader.userId, campaignId, priority: 'NORMAL',
        title: `${faction} could not do as you said`, message: `${why}.`, actionUrl: `/campaigns/${campaignId}/characters/${leader.id}#faction`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell a leader their order was refused (non-critical):', error)
  }
}

/** Somebody has read a leader's letter and written back. */
export async function tellOfAnswer(letter: { campaignId: string; characterId: string }, { faction, by, answer }: { faction: string; by: string | null; answer: string }): Promise<void> {
  try {
    const writer = await prisma.character.findUnique({ where: { id: letter.characterId }, select: { userId: true } })
    if (!writer) return
    await NotificationService.createNotification({
      type: 'WORLD_EVENT', userId: writer.userId, campaignId: letter.campaignId, priority: 'NORMAL',
      title: by ? `${by} has answered your letter` : `Your letter to ${faction}`, message: answer,
      actionUrl: `/campaigns/${letter.campaignId}/characters/${letter.characterId}#faction`,
    })
  } catch (error) {
    console.error('⚠️ Could not tell a leader their letter was answered (non-critical):', error)
  }
}

export async function tellLeaders(campaignId: string, changes: WorldChange[]): Promise<void> {
  await tellOfWar(campaignId, changes, undefined, true)
  try {
    const waiting = await prisma.factionMatter.findMany({
      where: { outcome: null, leaderToldAt: null, faction: { campaignId, leaderCharacterId: { not: null } } },
      include: { npc: { select: { name: true } }, faction: { select: { name: true, leaderCharacter: { select: { id: true, userId: true } } } } },
    })
    for (const matter of waiting) {
      const leader = matter.faction.leaderCharacter!
      const { count } = await prisma.factionMatter.updateMany({ where: { id: matter.id, leaderToldAt: null }, data: { leaderToldAt: new Date() } })
      if (count === 0) continue
      const challenge = matter.kind === 'CHALLENGE'
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: leader.userId, campaignId, priority: challenge ? 'HIGH' : 'NORMAL',
        title: challenge ? `${matter.npc.name} wants ${matter.faction.name}` : `${matter.npc.name} has a request`,
        message: challenge
          ? `They mean to lead ${matter.faction.name} instead of you. Deal with it in a scene.`
          : `They ask for ${describePetition(matter.law!, matter.repeal)}. ${matter.faction.name} is waiting for your answer. Give it in a scene.`,
        actionUrl: `/campaigns/${campaignId}/characters/${leader.id}#faction`,
      })
    }

    // relatedIds of a handover: the faction, then whoever lost it.
    const handovers = changes.filter((c) => c.entityType === 'NPC' && c.field === 'factionRole' && c.newValue === 'LEADER')
    const lost = await prisma.character.findMany({
      where: { campaignId, isAlive: true, id: { in: handovers.flatMap((c) => c.relatedIds?.slice(1) ?? []) } }, select: { id: true, userId: true },
    })
    for (const former of lost) {
      const handover = handovers.find((c) => c.relatedIds?.includes(former.id))!
      await NotificationService.createNotification({
        type: 'WORLD_EVENT', userId: former.userId, campaignId, priority: 'HIGH',
        title: 'You have been thrown out', message: `${handover.reason}. You no longer do.`,
        actionUrl: `/campaigns/${campaignId}/characters/${former.id}`,
      })
    }
  } catch (error) {
    console.error('⚠️ Could not tell faction leaders (non-critical):', error)
  }
}
