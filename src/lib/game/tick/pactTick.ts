// Leaders give each other their word, and are asked to keep it.
//
// After tickWars, so a war begun or settled this turn is already known. In
// order: pacts that have run their course are kept; whoever is under attack
// calls on those sworn to defend them, and those called on come or do not;
// then at most one new pact is sworn or offered in the whole world.
//
// Going to war on somebody breaks what was sworn to them where the war
// begins (warTick.ts, command.ts), not here.
//
// roster-exempt: a promise binds whoever gave it, simulated this turn or not.

import type { Pact, Prisma } from '@prisma/client'
import { SILENCE_IS_NO, OFFER_STANDS, breakPacts, callOn, faithless, offerPact, owesDefense, ranItsCourse, swear, temperOf, wouldCome, wouldSwear } from '../pacts'
import { canonicalPair, pairKey } from '../tieGraph'
import { band, type TickContext, type TickHandlerResult, type WorldChange } from './types'

const WARS = { participants: true, attacker: { select: { id: true, name: true } }, defender: { select: { id: true, name: true } } } satisfies Prisma.WarInclude

export async function tickPacts(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber: turn, dryRun } = ctx
  const changes: WorldChange[] = []
  const factions = new Map((await db.faction.findMany({
    where: { campaignId, isActive: true }, orderBy: { id: 'asc' },
    select: {
      id: true, name: true, military: true, resources: true, goal: true, leaderCharacterId: true, isDiscovered: true,
      members: { where: { isAlive: true, factionRole: 'LEADER' }, select: { id: true, factionId: true, disposition: true }, orderBy: [{ importance: 'desc' }, { id: 'asc' }], take: 1 },
    },
  })).map((f) => [f.id, f]))
  const [held, wars, meta] = await Promise.all([
    db.pact.findMany({ where: { campaignId, status: { in: ['STANDING', 'OFFERED'] } }, orderBy: [{ sinceTurn: 'asc' }, { id: 'asc' }] }),
    db.war.findMany({ where: { campaignId, status: 'ESCALATING' }, include: WARS, orderBy: { startedTurn: 'asc' } }),
    db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } }),
  ])
  const scene = meta?.currentTurnNumber ?? 0
  const doing = { db, turn, dryRun }
  const settle = (p: Pact, status: 'KEPT' | 'ENDED') => dryRun ? null : db.pact.update({ where: { id: p.id }, data: { status, turnSettled: turn, calledId: null, calledTurn: null, calledAtScene: null } })

  const standing: Pact[] = []
  for (const p of held) {
    const [by, to] = [factions.get(p.byFactionId), factions.get(p.toFactionId)]
    if (!by || !to || (p.status === 'OFFERED' && p.untilTurn <= turn)) await settle(p, 'ENDED')
    // Not in the middle of being asked to keep it.
    else if (p.status === 'STANDING' && p.untilTurn <= turn && !p.calledId) {
      await settle(p, 'KEPT')
      if (!dryRun) await thinkBetter(db, campaignId, by.members[0]?.id, to.members[0]?.id, turn)
      changes.push(ranItsCourse(campaignId, by, to, p.kind))
    } else standing.push(p)
  }

  const warOf = new Map(wars.flatMap((w) => w.participants.map((p) => [p.factionId, w] as const)))
  const broken = new Set<string>()
  for (const p of standing) {
    if (p.status !== 'STANDING' || p.kind === 'TRUCE' || broken.has(pairKey(p.byFactionId, p.toFactionId))) continue
    const asked = [[p.byFactionId, p.toFactionId], [p.toFactionId, p.byFactionId]].flatMap(([owing, caller]) => {
      const war = warOf.get(caller)
      if (!owesDefense(p, owing, caller) || !war || war.defenderFactionId !== caller) return []
      // Fighting already, there or elsewhere, or sworn to the other side too.
      const torn = standing.some((o) => o.status === 'STANDING' && [o.byFactionId, o.toFactionId].includes(owing) && [o.byFactionId, o.toFactionId].includes(war.attackerFactionId))
      return warOf.has(owing) || torn ? [] : [{ owing: factions.get(owing)!, caller: factions.get(caller)!, war }]
    })[0]
    if (!asked) {
      if (p.calledId && !dryRun) await db.pact.update({ where: { id: p.id }, data: { calledId: null, calledTurn: null, calledAtScene: null } })
      continue
    }
    const { owing, caller, war } = asked
    if (p.calledId !== owing.id) {
      if (!dryRun) await db.pact.update({ where: { id: p.id }, data: { calledId: owing.id, calledTurn: turn, calledAtScene: scene } })
      changes.push(callOn(campaignId, caller, owing, p.kind, war.attacker, war.contestedLocationId))
      continue
    }
    const never = async (how: string) => {
      broken.add(pairKey(owing.id, caller.id))
      changes.push(...(await breakPacts(doing, campaignId, owing, caller, how)))
    }
    if (owing.leaderCharacterId) {
      if (scene >= (p.calledAtScene ?? scene) + SILENCE_IS_NO) await never(`it was called on against ${war.attacker.name}, and never came`)
      continue
    }
    // With nobody left to send, nobody expects them.
    if (band(owing.military) === 'LOW') continue
    if (!wouldCome(temperOf(owing.members[0]?.disposition))) {
      await never(`it was called on against ${war.attacker.name}, and would not come`)
      continue
    }
    if (!dryRun) {
      await db.warParticipant.create({ data: { warId: war.id, factionId: owing.id, side: 'DEFENDER', joinedTurn: turn } })
      await db.pact.update({ where: { id: p.id }, data: { calledId: null, calledTurn: null, calledAtScene: null } })
    }
    warOf.set(owing.id, war)
    changes.push({
      entityType: 'FACTION', entityId: owing.id, entityName: owing.name, campaignId, field: 'warJoined', previousValue: 'at peace', newValue: 'at war (defender)',
      reason: `${owing.name} joins the war against ${war.attacker.name}, keeping its word to ${caller.name}`, significant: true, importance: 'MAJOR',
      originLocationId: war.contestedLocationId, relatedIds: [caller.id, war.attackerFactionId],
      causes: [{ type: 'faction.pactMade', involves: [owing.id, caller.id] }, { type: 'faction.pactCalled', involves: [owing.id, caller.id], within: 20 }, { type: 'faction.warDeclared', involves: [caller.id, war.attackerFactionId] }],
    })
  }

  const made = await somebodySwears(ctx, factions, standing, warOf, broken)
  if (made) changes.push(made)
  return { changes }
}

/** A word kept is worth something between the two who gave it. */
async function thinkBetter(db: TickContext['db'], campaignId: string, a: string | undefined, b: string | undefined, turn: number): Promise<void> {
  const pair = a && b ? canonicalPair(a, b) : null
  if (!pair) return
  const ends = { npcAId: pair.aId, npcBId: pair.bId }
  const tie = await db.npcTie.findUnique({ where: { npcAId_npcBId: ends } })
  if (tie?.type === 'RIVAL') await db.npcTie.delete({ where: { npcAId_npcBId: ends } })
  else if (!tie) await db.npcTie.create({ data: { campaignId, ...ends, type: 'ALLY', since: turn } })
}

interface Leading {
  id: string; name: string; military: number; resources: number; leaderCharacterId: string | null; isDiscovered: boolean
  members: Array<{ id: string; factionId: string | null; disposition: unknown }>
}

/** The first two, if any, with reason to swear something to each other. */
async function somebodySwears(ctx: TickContext, factions: Map<string, Leading>, standing: Pact[], warOf: Map<string, unknown>, broken: Set<string>): Promise<WorldChange | null> {
  const { db, campaignId, turnNumber: turn, dryRun } = ctx
  const ties = await db.factionTie.findMany({ where: { campaignId }, orderBy: [{ since: 'asc' }, { id: 'asc' }] })
  if (ties.length === 0) return null
  const rivals = new Map<string, Set<string>>()
  for (const t of ties.filter((t) => t.type === 'RIVAL')) {
    for (const [one, other] of [[t.factionAId, t.factionBId], [t.factionBId, t.factionAId]]) rivals.set(one, (rivals.get(one) ?? new Set()).add(other))
  }
  const { betrayed, heardOf } = await faithless(db, campaignId, turn, [...factions.values()].flatMap((f) => f.members))
  const cold = new Set((await db.pact.findMany({
    where: { campaignId, status: { in: ['REFUSED', 'ENDED'] }, turnSettled: { gt: turn - OFFER_STANDS } }, select: { byFactionId: true, toFactionId: true },
  })).map((p) => pairKey(p.byFactionId, p.toFactionId)))
  const weary = (f: Leading) => band(f.military) === 'LOW' || band(f.resources) === 'LOW'

  for (const tie of ties) {
    const [a, b] = [factions.get(tie.factionAId), factions.get(tie.factionBId)]
    const key = pairKey(tie.factionAId, tie.factionBId)
    // Feelings a turn old are not yet something to swear on.
    if (!a || !b || tie.since >= turn - 1 || broken.has(key) || betrayed.has(key) || cold.has(key)) continue
    // Somebody has to give their word, and only one of them can be a player.
    if ([a, b].some((f) => !f.leaderCharacterId && f.members.length === 0) || (a.leaderCharacterId && b.leaderCharacterId)) continue
    const has = standing.some((p) => pairKey(p.byFactionId, p.toFactionId) === key)
    if (has || heardOf(a.id, b.id) || heardOf(b.id, a.id) || warOf.has(a.id) || warOf.has(b.id)) continue

    const shared = [...(rivals.get(a.id) ?? [])].some((id) => rivals.get(b.id)?.has(id))
    const strong = [a, b].find((f) => band(f.military) === 'HIGH')
    const weak = [a, b].find((f) => band(f.military) === 'LOW' && (rivals.get(f.id)?.size ?? 0) > 0)
    const [kind, by, to] = tie.type === 'RIVAL' ? (weary(a) && weary(b) ? ['TRUCE', a, b] as const : [null, a, b] as const)
      : strong && weak && strong !== weak ? ['GUARANTEE', strong, weak] as const
      : shared ? ['AID', a, b] as const : [null, a, b] as const
    if (!kind) continue
    const willing = (me: Leading, them: Leading) => me.leaderCharacterId !== null
      || wouldSwear(kind, me.id === by.id, me, them, { tie: tie.type, sharedEnemy: shared, faithless: false, trusted: false })
    if (!willing(a, b) || !willing(b, a)) continue

    const doing = { db, turn, dryRun, causes: [{ type: 'faction.relationship', involves: [a.id, b.id], newValue: [tie.type] }] }
    const player = [a, b].find((f) => f.leaderCharacterId)
    if (!player) return swear(doing, campaignId, kind, by, to)
    const other = player === a ? b : a
    // A player is asked by those they know, and never for something they would be giving.
    if (!other.isDiscovered || (kind === 'GUARANTEE' && by === player)) continue
    return offerPact(doing, campaignId, kind, other, player)
  }
  return null
}
