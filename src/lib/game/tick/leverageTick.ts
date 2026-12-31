// Secrets put to use while nobody is playing.
//
// Somebody with a reason to holds what they know over whoever it would hurt
// instead of letting it out (tick/secretTick.ts leaves them to it). An NPC
// answers for themselves the next turn. A player hears of it and has time to
// answer in a scene. Saying nothing is a refusal.

import { TickContext, TickHandlerResult, WorldChange, stableHash } from './types'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { TO_ANSWER, decidePetition } from './politicsTick'
import { OVERDUE_GRACE_SCENES } from '../pledges'
import { HELD, backDown, defy, giveIn, holderOf, lapse, letItOut, targetOf } from '../leverage'
import { carriesItOut, givesIn, wantOf } from '../leverageTerms'
import { regard, regardMap, STRONG_FEELING } from '../regard'
import { RULED } from '../rule'
import { TIE_INCLUDE, factionTies } from '../tieGraph'
import { findRivalIds } from './types'

const PRESS_PCT = 5
/** Turns before somebody who was paid comes back for more. */
export const COMES_BACK = 12
const SCHEMING = 55

export async function tickLeverage(ctx: TickContext): Promise<TickHandlerResult> {
  if (ctx.dryRun) return { changes: [] }
  const answered = await answers(ctx)
  await newDemands(ctx)
  return { changes: answered }
}

async function answers({ db, campaignId, turnNumber: turn }: TickContext): Promise<WorldChange[]> {
  const changes: WorldChange[] = []
  const open = await db.leverage.findMany({ where: { campaignId, status: { in: ['PRESSED', 'DEFIED'] } }, include: HELD, orderBy: { id: 'asc' } })
  if (open.length === 0) return changes
  const scene = (await db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } }))?.currentTurnNumber ?? 0
  for (const l of open) {
    if (l.secret.exposedTurn !== null || !holderOf(l).isAlive || !targetOf(l).isAlive) {
      await lapse(db, l, turn)
      continue
    }
    const waited = turn - l.turnPressed
    if (l.status === 'PRESSED' && l.targetNpc) {
      if (waited < 1) continue
      const before = await db.leverage.count({ where: { secretId: l.secretId, targetNpcId: l.targetNpcId, status: 'GAVE_IN' } })
      const them = parseDisposition(l.targetNpc.disposition) ?? NEUTRAL_DISPOSITION
      changes.push(...(await (givesIn(them, l.secret.weight, l.want, before) ? giveIn(db, l, turn) : defy(db, l, turn))))
      // A player who asked hears back (notifications/leverage-notices.ts).
      if (l.holderCharacterId) await db.leverage.update({ where: { id: l.id }, data: { toldAt: null } })
    } else if (l.status === 'PRESSED' && waited >= TO_ANSWER && scene >= l.sceneRaised + OVERDUE_GRACE_SCENES) {
      changes.push(...(await defy(db, l, turn)))
    }
    // What a player does with a refusal is up to them.
    if (l.status !== 'DEFIED' || !l.holderNpc || (l.targetNpc && waited < 2)) continue
    const nerve = parseDisposition(l.holderNpc.disposition) ?? NEUTRAL_DISPOSITION
    const fear = l.targetCharacter ? regardMap(l.targetCharacter.relationships)[l.holderNpc.id]?.fear ?? 0 : 0
    const leads = l.targetNpc
      ? l.targetNpc.factionRole === 'LEADER'
      : (await db.faction.count({ where: { campaignId, isActive: true, leaderCharacterId: l.targetCharacterId } })) > 0
    if (carriesItOut({ selfPreservation: nerve.selfPreservation, fear }, leads)) changes.push(...(await letItOut(db, l, turn)))
    else await backDown(db, l, turn)
  }
  return changes
}

async function newDemands({ db, campaignId, turnNumber: turn }: TickContext): Promise<void> {
  const secrets = await db.secret.findMany({
    where: { campaignId, exposedTurn: null, turnCreated: { lt: turn }, knowers: { some: { suspects: false, npc: { isAlive: true } } } },
    include: { knowers: { where: { suspects: false } }, leverage: true, character: { select: { id: true, isAlive: true, relationships: true, resources: true } } },
    orderBy: { id: 'asc' },
  })
  // Most turns nobody moves, and nothing more is read.
  const moves = secrets.flatMap((s) => s.knowers.filter((k) => k.npcId && k.npcId !== s.npcId && stableHash(`${turn}:${s.id}:${k.npcId}:press`) % 100 < PRESS_PCT).map((k) => ({ s, npcId: k.npcId! })))
  if (moves.length === 0) return

  const factions = await db.faction.findMany({ where: { campaignId, isActive: true }, include: { ...RULED, ...TIE_INCLUDE }, orderBy: { id: 'asc' } })
  const wars = await db.war.findMany({ where: { campaignId, status: 'ESCALATING' }, select: { participants: { select: { factionId: true, side: true } } } })
  const atOddsWith = (f: (typeof factions)[number]) => [
    ...findRivalIds(factionTies(f)),
    ...wars.flatMap(({ participants: p }) => {
      const side = p.find((x) => x.factionId === f.id)?.side
      return side ? p.filter((x) => x.side !== side).map((x) => x.factionId) : []
    }),
  ]
  const scene = (await db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } }))?.currentTurnNumber ?? 0
  // One thing at a time for anybody.
  const pressed = new Set(secrets.flatMap((s) => s.leverage.filter((l) => l.status === 'PRESSED' || l.status === 'DEFIED').map((l) => l.targetNpcId ?? l.targetCharacterId)))

  for (const { s, npcId } of moves) {
    const past = s.leverage.filter((l) => l.holderNpcId === npcId)
    // Paid once, they come back for more. Refused once, they are done.
    if (past.some((l) => l.status !== 'GAVE_IN' || turn - (l.turnSettled ?? 0) < COMES_BACK)) continue
    const targetId = s.characterId ?? s.npcId ?? factions.find((f) => f.id === s.factionId)?.members.find((m) => m.factionRole === 'LEADER')?.id
    if (!targetId || targetId === npcId || pressed.has(targetId)) continue
    const holder = await db.nPC.findUnique({ where: { id: npcId }, select: { isAlive: true, isDiscovered: true, factionId: true, disposition: true } })
    if (!holder?.isAlive) continue
    const nature = parseDisposition(holder.disposition) ?? NEUTRAL_DISPOSITION
    const home = factions.find((f) => f.id === holder.factionId)
    const isPlayer = s.characterId !== null
    const leads = factions.find((f) => (isPlayer ? f.leaderCharacterId === targetId : !f.leaderCharacterId && f.members.some((m) => m.id === targetId && m.factionRole === 'LEADER')))

    // A reason to: they want more than they have, or they are no friend.
    let hostile = Boolean(leads && home && atOddsWith(leads).includes(home.id))
    if (isPlayer) {
      const feeling = regardMap(s.character!.relationships)[npcId]
      // A player is only ever squeezed by somebody they have met.
      if (!s.character!.isAlive || !holder.isDiscovered || regard(feeling) >= STRONG_FEELING) continue
      hostile ||= regard(feeling) <= -STRONG_FEELING
    } else {
      const tie = await db.npcTie.findFirst({ where: { OR: [{ npcAId: npcId, npcBId: targetId }, { npcAId: targetId, npcBId: npcId }] }, select: { type: true } })
      if (tie?.type === 'ALLY') continue
      hostile ||= tie?.type === 'RIVAL'
      const target = await db.nPC.findUnique({ where: { id: targetId }, select: { isAlive: true } })
      if (!target?.isAlive) continue
    }
    if (!hostile && nature.ambition < SCHEMING) continue

    const petition = home ? decidePetition({ ...home, members: home.members.filter((m) => m.id === npcId) }) : null
    const gold = (s.character?.resources as { gold?: unknown } | null)?.gold
    const knowsMore = !isPlayer && (await db.secret.count({
      where: {
        campaignId, exposedTurn: null, id: { not: s.id },
        AND: [{ OR: [{ npcId: null }, { npcId: { not: npcId } }] }, { knowers: { some: { npcId: targetId, suspects: false } } }, { knowers: { none: { npcId, suspects: false } } }],
      },
    })) > 0
    const asks = wantOf(
      { ambition: nature.ambition, loyalty: nature.loyalty, factionId: holder.factionId, law: petition && { kind: petition.law, repeal: petition.repeal } },
      { isPlayer, gold: typeof gold === 'number' ? gold : 0, leads: leads ? { id: leads.id, resources: leads.resources, atOddsWith: atOddsWith(leads) } : null, knowsMore },
      s.weight
    )
    if (!asks) continue
    pressed.add(targetId)
    await db.leverage.create({
      data: {
        campaignId, secretId: s.id, holderNpcId: npcId, targetNpcId: isPlayer ? null : targetId, targetCharacterId: isPlayer ? targetId : null,
        want: asks.want, amount: asks.amount ?? null, law: asks.want === 'LAW' ? petition!.law : null, repeal: asks.want === 'LAW' && petition!.repeal,
        turnPressed: turn, sceneRaised: scene, toldAt: isPlayer ? null : new Date(),
      },
    })
    await db.secretKnower.updateMany({ where: { secretId: s.id, npcId }, data: { subjectAware: true } })
  }
}
