// src/lib/game/tick/questTick.ts
//
// Quests notice the world.
//
// Until this handler a quest only ever changed inside a scene. The person
// who asked for it could die, their faction could fall apart, the war it was
// about could end, and the quest log would go on naming a dead client and a
// reward nobody was left to pay.
//
// Two rules, both deterministic:
//
//   THE GIVER IS GONE. A dead giver's faction still wants the job done, so
//   its current leader takes it over (or the faction itself, if it has no
//   leader the party knows of). A collapsed faction's remnant does the same.
//   With nobody to take it over, the job loses its client and its promised
//   reward, and the note on it says so.
//
//   THE WAR IS OVER. A quest whose own text is about a war hears when that
//   war ends.
//
// What it deliberately never does is close a quest. Whether a job is still
// worth doing once its client is dead is the players' decision, and FAILED
// is a one-way status: closing it here could kill a rescue two rooms from
// the end because somebody died offscreen.
//
// Fog of war: the quest log is read by players, so nothing here may name a
// person or faction they have not discovered.

// roster-exempt: this reads the givers of the campaign's open quests, not a
// simulated slice of the world. Following the roster would make a quest
// learn of its giver's death only when that faction's turn came round.

import { TickContext, TickHandlerResult, WorldChange } from './types'
import { whoHeardOfDeaths } from './pledgeTick'
import { appendBounded, QUEST_PROGRESS_BOUNDS } from '../textAppend'

interface QuestHeir {
  kind: 'npc' | 'faction'
  id: string
  name: string
}

export interface GiverFaction {
  id: string
  name: string
  isActive: boolean
  isDiscovered: boolean
  /** Living members holding the LEADER role. */
  leaders: Array<{ id: string; name: string; isDiscovered: boolean }>
}

/**
 * Pure: who takes over a job when its giver is gone, or null for nobody.
 * An undiscovered faction is nobody: naming it would hand the party a
 * secret through their own quest log.
 */
export function decideQuestHeir(faction: GiverFaction | null): QuestHeir | null {
  if (!faction || !faction.isActive || !faction.isDiscovered) return null
  const leader = faction.leaders.find((l) => l.isDiscovered)
  return leader
    ? { kind: 'npc', id: leader.id, name: leader.name }
    : { kind: 'faction', id: faction.id, name: faction.name }
}

/** Pure: the line the quest log gains when its giver is gone. */
export function questGiverNote(
  lost: { name: string; kind: 'npc' | 'faction' },
  heir: QuestHeir | null,
  reward: string | null
): string {
  const what = lost.kind === 'npc' ? `${lost.name} is dead` : `${lost.name} is no more`
  if (heir) return `${what}. ${heir.name} wants the job finished.`
  return reward
    ? `${what}, and the promised reward went too: ${reward.replace(/\s+/g, ' ').trim()}`
    : `${what}. Nobody is left to answer to for this.`
}

/** Pure: does this text use this name, as whole words? */
export function mentionsName(text: string, name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed) return false
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text)
}

/** Pure: is this quest about this war? It has to name the war, or both sides. */
export function questConcernsWar(
  quest: { name: string; description: string; objective: string | null },
  war: { name: string; attacker: string; defender: string }
): boolean {
  const text = [quest.name, quest.description, quest.objective ?? ''].join('\n')
  return (
    mentionsName(text, war.name) || (mentionsName(text, war.attacker) && mentionsName(text, war.defender))
  )
}

const FACTION_SELECT = {
  id: true,
  name: true,
  isActive: true,
  isDiscovered: true,
  members: {
    where: { isAlive: true, factionRole: 'LEADER' as const },
    select: { id: true, name: true, isDiscovered: true },
    orderBy: [{ importance: 'desc' as const }, { id: 'asc' as const }],
  },
}

export async function tickQuests(ctx: TickContext): Promise<TickHandlerResult> {
  const quests = await ctx.db.quest.findMany({
    where: { campaignId: ctx.campaignId, status: 'ACTIVE' },
    select: {
      id: true,
      name: true,
      description: true,
      objective: true,
      reward: true,
      progressLog: true,
      updatedAt: true,
      givenByNpc: { select: { id: true, name: true, isAlive: true, faction: { select: FACTION_SELECT } } },
      givenByFaction: { select: FACTION_SELECT },
    },
    orderBy: { createdAt: 'asc' },
  })
  if (quests.length === 0) return { changes: [] }

  const endedWars = await ctx.db.war.findMany({
    where: {
      campaignId: ctx.campaignId,
      status: 'RESOLVED',
      resolvedTurn: ctx.turnNumber,
      attacker: { isDiscovered: true },
      defender: { isDiscovered: true },
    },
    select: { name: true, attacker: { select: { name: true } }, defender: { select: { name: true } } },
  })

  // The log is the party's, so it learns of a death when one of them does.
  const deadGivers = quests.flatMap((q) => (q.givenByNpc && !q.givenByNpc.isAlive ? [q.givenByNpc.id] : []))
  const party = deadGivers.length === 0 ? [] : await ctx.db.character.findMany({
    where: { campaignId: ctx.campaignId, isAlive: true }, select: { id: true },
  })
  const heardOf = await whoHeardOfDeaths(ctx, deadGivers)
  const known = (npcId: string) => party.length === 0 || party.some((c) => heardOf(npcId, c.id))

  const changes: WorldChange[] = []

  for (const quest of quests) {
    const notes: string[] = []
    const data: Record<string, string | null> = {}

    for (const war of endedWars) {
      const sides = { name: war.name, attacker: war.attacker.name, defender: war.defender.name }
      if (questConcernsWar(quest, sides)) {
        notes.push(`The war between ${sides.attacker} and ${sides.defender} is over.`)
      }
    }

    const { givenByNpc: npc, givenByFaction: faction } = quest
    let lost: { id: string; name: string; kind: 'npc' | 'faction' } | null = null
    let heir: QuestHeir | null = null
    if (npc && !npc.isAlive && known(npc.id)) {
      lost = { id: npc.id, name: npc.name, kind: 'npc' }
      heir = decideQuestHeir(npc.faction && { ...npc.faction, leaders: npc.faction.members })
    } else if (!npc && faction && !faction.isActive) {
      lost = { id: faction.id, name: faction.name, kind: 'faction' }
      // The faction founded out of a collapse is named after what it came
      // from (decideFactionFounding), and inherits its unfinished business.
      const remnant = await ctx.db.faction.findFirst({
        where: { campaignId: ctx.campaignId, name: `${faction.name} Remnant`, isActive: true },
        select: FACTION_SELECT,
      })
      heir = decideQuestHeir(remnant && { ...remnant, leaders: remnant.members })
    }

    if (lost) {
      notes.push(questGiverNote(lost, heir, quest.reward))
      data.givenByNpcId = heir?.kind === 'npc' ? heir.id : null
      data.givenByFactionId = heir?.kind === 'faction' ? heir.id : null
      // With nobody left the old name stays on the job as history; the note
      // says what became of them.
      if (heir) data.givenBy = heir.name
      else data.reward = null
    }

    if (notes.length === 0) continue

    if (!ctx.dryRun) {
      // Guarded on the row as read: a scene resolving at the same moment may
      // have finished this quest or added to its log, and its version wins.
      // A missed giver change is picked up again next turn.
      const written = await ctx.db.quest.updateMany({
        where: { id: quest.id, status: 'ACTIVE', updatedAt: quest.updatedAt },
        data: {
          ...data,
          progressLog: appendBounded(quest.progressLog, notes.join(' '), QUEST_PROGRESS_BOUNDS),
        },
      })
      if (written.count === 0) continue
    }

    if (lost) {
      changes.push({
        entityType: 'QUEST',
        entityId: quest.id,
        entityName: quest.name,
        campaignId: ctx.campaignId,
        field: 'giver',
        previousValue: lost.name,
        newValue: heir?.name ?? 'nobody',
        reason: `"${quest.name}": ${questGiverNote(lost, heir, quest.reward)}`,
        significant: true,
        importance: 'NORMAL',
        relatedIds: [lost.id],
      })
    }
  }

  return { changes }
}
