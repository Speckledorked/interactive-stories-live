// src/lib/game/tick/armyTick.ts
//
// Armies in the field. When a faction goes to war its army is raised at home
// and marches to the fighting, one stretch of road a turn. Until it arrives
// the faction fights at a fraction of its strength (armies.ts, read by
// warTick). When the war is over it marches home and stands down.
//
// Armies on opposite sides that meet on the way fight there and then: both
// lose people, the beaten fall back, and the war swings (armies.ts). What the
// two sides do to each other once both are at the front is the war itself,
// but the day the second of them gets there is a battle too.
//
// Runs right before warTick, so an army that arrives this turn fights this
// turn, and a war declared this turn raises its armies the next.

// roster-exempt: driven by the wars being fought. Who is in one is a fact
// about the war, and warTick settles them all.

import { TickContext, TickHandlerResult, WorldChange } from './types'
import { fallBack, fight, holdTheRoad, hostileGround, march, meeting, seatOf, type Move, type Position } from '../armies'
import { coverOf, roadsClosed } from '../terrain'
import { clamp } from './types'

/** Where each faction's leader is, by faction. */
export async function leadersAt(db: TickContext['db'], campaignId: string): Promise<Map<string, string | null>> {
  const [npcs, led] = await Promise.all([
    db.nPC.findMany({
      where: { campaignId, isAlive: true, factionRole: 'LEADER', factionId: { not: null } },
      select: { factionId: true, locationId: true },
    }),
    db.faction.findMany({
      where: { campaignId, isActive: true, leaderCharacterId: { not: null } },
      select: { id: true, leaderCharacter: { select: { locationId: true } } },
    }),
  ])
  const at = new Map(npcs.map((n) => [n.factionId!, n.locationId]))
  for (const f of led) at.set(f.id, f.leaderCharacter?.locationId ?? null)
  return at
}

type Told = 'armyRaised' | 'armyArrived' | 'armyHome' | 'armyPassed' | 'battle'
const MATTERS: Record<Told, WorldChange['importance']> = { armyRaised: 'MINOR', armyHome: 'MINOR', armyArrived: 'NORMAL', armyPassed: 'NORMAL', battle: 'MAJOR' }

export async function tickArmies(ctx: TickContext): Promise<TickHandlerResult> {
  const { campaignId, turnNumber: turn, db } = ctx
  const [wars, armies] = await Promise.all([
    db.war.findMany({
      where: { campaignId, status: 'ESCALATING' },
      select: {
        id: true, momentum: true, attackerFactionId: true, defenderFactionId: true, contestedLocationId: true,
        participants: { select: { factionId: true, side: true, faction: { select: { id: true, name: true, isActive: true, military: true, leaderCharacterId: true, armyOrderId: true } } } },
      },
      orderBy: { id: 'asc' },
    }),
    db.army.findMany({ where: { campaignId }, include: { faction: { select: { id: true, name: true, isActive: true } } } }),
  ])
  // Orders last as long as the war, and as long as whoever gave them leads.
  if (!ctx.dryRun) {
    const fighting = wars.flatMap((w) => w.participants.map((p) => p.factionId))
    await db.faction.updateMany({
      where: { campaignId, armyOrderId: { not: null }, OR: [{ leaderCharacterId: null }, { id: { notIn: fighting } }] }, data: { armyOrderId: null },
    })
  }
  if (wars.length === 0 && armies.length === 0) return { changes: [] }

  const [places, edges, leaderAt] = await Promise.all([
    db.location.findMany({
      where: { campaignId },
      select: { id: true, name: true, ownerFactionId: true, population: true, weather: true, weatherSeverity: true, terrain: true },
    }),
    db.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    leadersAt(db, campaignId),
  ])
  const placeOf = new Map(places.map((p) => [p.id, p]))
  const nameOf = new Map(places.map((p) => [p.id, p.name]))
  const closed = new Set(places.filter(roadsClosed).map((p) => p.id))
  const seat = (factionId: string) => seatOf(factionId, places, leaderAt.get(factionId) ?? null)

  const changes: WorldChange[] = []
  const tell = (faction: { id: string; name: string }, { field }: { field: Told }, at: string, reason: string, relatedIds: string[], newValue = nameOf.get(at) ?? '') =>
    changes.push({
      entityType: 'FACTION', entityId: faction.id, entityName: faction.name, campaignId, field,
      previousValue: '', newValue, reason,
      significant: MATTERS[field] !== 'MINOR', importance: MATTERS[field],
      originLocationId: at, relatedIds,
    })

  const armyOf = new Map(armies.map((a) => [a.factionId, a]))
  const atWar = new Set<string>()

  for (const war of wars) {
    // A war over no particular place is fought at the defender's door.
    const front = war.contestedLocationId ?? seat(war.defenderFactionId)
    if (!front) continue
    const marching: Array<Move & { army: (typeof armies)[number]; side: string; faction: (typeof war.participants)[number]['faction']; foughtAt?: string; ordered: boolean }> = []
    for (const { side, faction } of war.participants) {
      if (!faction.isActive || atWar.has(faction.id)) continue
      atWar.add(faction.id)
      const against = side === 'ATTACKER' ? war.defenderFactionId : war.attackerFactionId
      const army = armyOf.get(faction.id)
      // A player who leads may have sent it somewhere else than the fighting.
      const to = (faction.leaderCharacterId && faction.armyOrderId && placeOf.has(faction.armyOrderId) ? faction.armyOrderId : null) ?? front

      if (!army) {
        const from = seat(faction.id) ?? front
        const turnArrived = from === front && to === front ? turn : null
        if (!ctx.dryRun) {
          await db.army.create({ data: { campaignId, factionId: faction.id, warId: war.id, locationId: from, turnRaised: turn, turnArrived } })
        }
        tell(faction, { field: 'armyRaised' }, from, from === to
          ? `The army of ${faction.name} makes its stand at ${nameOf.get(to)}`
          : `The army of ${faction.name} sets out from ${nameOf.get(from)} for ${nameOf.get(to)}`, [against, from])
        continue
      }
      const before: Position = { locationId: army.locationId, nextLocationId: army.nextLocationId, roadLeft: army.roadLeft, roadLength: army.roadLength }
      marching.push({ army, side, faction, before, after: march(before, to, edges, closed), ordered: to !== front })
    }

    // Who runs into whom, each army fighting once at most.
    let momentum = war.momentum
    for (const one of marching.filter((m) => m.side === 'ATTACKER')) {
      for (const other of marching.filter((m) => m.side === 'DEFENDER')) {
        const met = one.foughtAt || other.foughtAt ? null : meeting(one, other)
        if (!met) continue
        const cover = (m: typeof one) => {
          const place = 'at' in met ? placeOf.get(met.at) : undefined
          return place && ['OWN', 'FRIENDLY'].includes(hostileGround(m.faction.id, place.ownerFactionId, war)) ? coverOf(place.terrain) : 1
        }
        const result = fight(
          { factionId: one.faction.id, military: one.faction.military, cover: cover(one) },
          { factionId: other.faction.id, military: other.faction.military, cover: cover(other) }, `${war.id}:${turn}`
        )
        const [won, lost] = result.won === one.faction.id ? [one, other] : [other, one]
        const near = 'at' in met ? met.at : lost.before.locationId
        momentum = clamp(momentum + (won.side === 'ATTACKER' ? result.shift : -result.shift), -100, 100)
        if ('between' in met) won.after = holdTheRoad(won)
        lost.after = fallBack(lost, met, seat(lost.faction.id), edges)
        for (const [m, loss] of [[won, result.losses.won], [lost, result.losses.lost]] as const) {
          m.foughtAt = near
          m.faction.military = clamp(m.faction.military - loss, 0, 100)
          if (!ctx.dryRun) await db.faction.update({ where: { id: m.faction.id }, data: { military: m.faction.military } })
        }
        const where = 'at' in met ? `at ${nameOf.get(met.at)}` : `on the road between ${met.between.map((id) => nameOf.get(id)).join(' and ')}`
        const held = lost.after.nextLocationId === null && 'at' in met && lost.after.locationId === met.at
        tell(won.faction, { field: 'battle' }, near, `${won.faction.name} beats the army of ${lost.faction.name} ${where}, and ${held ? 'pens it inside' : 'drives it back'}`,
          [lost.faction.id, ...('at' in met ? [met.at] : met.between)], 'won')
      }
    }
    if (momentum !== war.momentum && !ctx.dryRun) await db.war.update({ where: { id: war.id }, data: { momentum } })

    for (const { army, side, faction, before, after, ordered } of marching) {
      const arrived = !ordered && after.locationId === front && !after.nextLocationId
      const there = arrived && army.warId === war.id && army.turnArrived !== null
      if (there && before.locationId === after.locationId && !before.nextLocationId) continue
      if (!ctx.dryRun) await move(ctx, army.id, war.id, after, arrived ? turn : null)
      const against = side === 'ATTACKER' ? war.defenderFactionId : war.attackerFactionId
      if (arrived) {
        tell(faction, { field: 'armyArrived' }, front, `The army of ${faction.name} has reached the fighting at ${nameOf.get(front)}`, [against, front])
      } else if (!after.nextLocationId && after.locationId !== before.locationId && hostileGround(faction.id, placeOf.get(after.locationId)?.ownerFactionId ?? null, war) !== 'OWN') {
        tell(faction, { field: 'armyPassed' }, after.locationId, `The army of ${faction.name} comes through ${nameOf.get(after.locationId)} and lives off what it finds there`, [against, after.locationId])
      }
    }
  }

  for (const army of armies) {
    if (atWar.has(army.factionId)) continue
    const home = army.faction.isActive ? seat(army.factionId) : null
    const now = home ? march(army, home, edges, closed) : null
    if (now && home && (now.nextLocationId || now.locationId !== home)) {
      if (!ctx.dryRun) await move(ctx, army.id, null, now, null)
      continue
    }
    if (!ctx.dryRun) await db.army.delete({ where: { id: army.id } })
    if (home) tell(army.faction, { field: 'armyHome' }, home, `The army of ${army.faction.name} is home at ${nameOf.get(home)}`, [home])
  }

  return { changes }
}

async function move(ctx: TickContext, id: string, warId: string | null, to: Position, turnArrived: number | null): Promise<void> {
  await ctx.db.army.update({
    where: { id },
    data: {
      warId, turnArrived,
      locationId: to.locationId, nextLocationId: to.nextLocationId, roadLeft: to.roadLeft, roadLength: to.roadLength,
    },
  })
}
