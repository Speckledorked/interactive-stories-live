// A player ruling from their character page, outside any scene.
//
// Who is asking is the route's business
// (api/campaigns/[id]/characters/[characterId]/faction).

import type { FactionGoal, FactionLawKind } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { Answer } from './laws'
import { RULED, RuleError, answerMatter, changeLaw, ruleSheet, type RuleSheet } from './rule'
import type { WorldChange } from './tick/types'
import { currentSimulationTurn } from './tick/simulationClock'
import { persistWorldEvents } from './tick/worldEventLog'
import { simTurn } from './turnClock'
import { sceneWorldChange } from './worldUpdaters/sceneWorldEvents'

export type Decision = { goal: FactionGoal } | { law: FactionLawKind; enact: boolean } | { matterId: string; answer: Answer }

export async function factionsLedBy(characterId: string, yours: boolean): Promise<RuleSheet[]> {
  const led = await prisma.faction.findMany({ where: { leaderCharacterId: characterId, isActive: true }, select: { id: true }, orderBy: { name: 'asc' } })
  return Promise.all(led.map((f) => ruleSheet(prisma, f.id, yours)))
}

/** Carries it out and returns what there is to tell. Throws RuleError when it cannot be done. */
export async function decide(
  character: { id: string; name: string; campaignId: string }, factionId: string, decision: Decision
): Promise<string[]> {
  const { campaignId } = character
  const turn = simTurn(await currentSimulationTurn(campaignId))
  const changes: WorldChange[] = await prisma.$transaction(async (db) => {
    // Two tabs, or a turn of the world, must not decide the same thing twice.
    await db.$queryRaw`SELECT id FROM "Faction" WHERE id = ${factionId} FOR UPDATE`
    const f = await db.faction.findFirst({ where: { id: factionId, campaignId, isActive: true, leaderCharacterId: character.id }, include: RULED })
    if (!f) throw new RuleError('That faction no longer answers to you')
    const ruling = { db, turn }
    if ('law' in decision) return changeLaw(ruling, f, decision.law, decision.enact)
    if ('matterId' in decision) {
      const matter = f.matters.find((m) => m.id === decision.matterId)
      if (!matter) throw new RuleError('That has already been settled')
      return answerMatter(ruling, f, matter, decision.answer)
    }
    const { goal } = decision
    if (goal === f.goal) return []
    await db.faction.update({ where: { id: f.id }, data: { goal } })
    return [sceneWorldChange(campaignId, 'FACTION', f.id, f.name, 'goal', f.goal, goal, `${character.name} has turned ${f.name} to a new purpose`)]
  })

  const { events } = await persistWorldEvents(campaignId, turn, changes.map((change) => ({ ...change, origin: 'sceneResolution' as const })))
  await prisma.eventWitness.createMany({
    data: events.filter((e) => e.significant).map((e) => ({
      campaignId, worldEventId: e.id, characterId: character.id, grade: 'WITNESSED' as const, turnNumber: turn,
    })),
    skipDuplicates: true,
  })
  return changes.filter((c) => c.significant).map((c) => c.reason)
}
