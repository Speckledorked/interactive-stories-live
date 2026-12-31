// src/lib/game/tick/armyTick.ts
//
// Armies in the field. When a faction goes to war its army is raised at home
// and marches to the fighting, one stretch of road a turn. Until it arrives
// the faction fights at a fraction of its strength (armies.ts, read by
// warTick). When the war is over it marches home and stands down.
//
// Runs right before warTick, so an army that arrives this turn fights this
// turn, and a war declared this turn raises its armies the next.

// roster-exempt: driven by the wars being fought. Who is in one is a fact
// about the war, and warTick settles them all.

import { TickContext, TickHandlerResult, WorldChange } from './types'
import { march, seatOf, type Position } from '../armies'
import { isSevereWeather } from './weatherTick'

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

export async function tickArmies(ctx: TickContext): Promise<TickHandlerResult> {
  const { campaignId, turnNumber: turn, db } = ctx
  const [wars, armies] = await Promise.all([
    db.war.findMany({
      where: { campaignId, status: 'ESCALATING' },
      select: {
        id: true, attackerFactionId: true, defenderFactionId: true, contestedLocationId: true,
        participants: { select: { side: true, faction: { select: { id: true, name: true, isActive: true } } } },
      },
    }),
    db.army.findMany({ where: { campaignId }, include: { faction: { select: { id: true, name: true, isActive: true } } } }),
  ])
  if (wars.length === 0 && armies.length === 0) return { changes: [] }

  const [places, edges, leaderAt] = await Promise.all([
    db.location.findMany({
      where: { campaignId },
      select: { id: true, name: true, ownerFactionId: true, population: true, weather: true, weatherSeverity: true },
    }),
    db.locationAdjacency.findMany({ where: { campaignId }, select: { locationAId: true, locationBId: true, distance: true } }),
    leadersAt(db, campaignId),
  ])
  const nameOf = new Map(places.map((p) => [p.id, p.name]))
  const stormy = new Set(places.filter((p) => isSevereWeather(p.weather, p.weatherSeverity)).map((p) => p.id))
  const seat = (factionId: string) => seatOf(factionId, places, leaderAt.get(factionId) ?? null)

  const changes: WorldChange[] = []
  const tell = (faction: { id: string; name: string }, { field }: { field: 'armyRaised' | 'armyArrived' | 'armyHome' }, at: string, reason: string, relatedIds: string[]) =>
    changes.push({
      entityType: 'FACTION', entityId: faction.id, entityName: faction.name, campaignId, field,
      previousValue: '', newValue: nameOf.get(at) ?? '', reason,
      significant: field === 'armyArrived', importance: field === 'armyArrived' ? 'NORMAL' : 'MINOR',
      originLocationId: at, relatedIds,
    })

  const armyOf = new Map(armies.map((a) => [a.factionId, a]))
  const atWar = new Set<string>()

  for (const war of wars) {
    // A war over no particular place is fought at the defender's door.
    const front = war.contestedLocationId ?? seat(war.defenderFactionId)
    if (!front) continue
    for (const { side, faction } of war.participants) {
      if (!faction.isActive || atWar.has(faction.id)) continue
      atWar.add(faction.id)
      const against = side === 'ATTACKER' ? war.defenderFactionId : war.attackerFactionId
      const army = armyOf.get(faction.id)

      if (!army) {
        const from = seat(faction.id) ?? front
        const turnArrived = from === front ? turn : null
        if (!ctx.dryRun) {
          await db.army.create({ data: { campaignId, factionId: faction.id, warId: war.id, locationId: from, turnRaised: turn, turnArrived } })
        }
        tell(faction, { field: 'armyRaised' }, from, from === front
          ? `The army of ${faction.name} makes its stand at ${nameOf.get(front)}`
          : `The army of ${faction.name} sets out from ${nameOf.get(from)} for ${nameOf.get(front)}`, [against, from])
        continue
      }

      const newWar = army.warId !== war.id
      if (!newWar && army.turnArrived !== null && army.locationId === front && !army.nextLocationId) continue
      const now = march(army, front, edges, stormy)
      const arrived = now.locationId === front && !now.nextLocationId
      if (!ctx.dryRun) await move(ctx, army.id, war.id, now, arrived ? turn : null)
      if (arrived) {
        tell(faction, { field: 'armyArrived' }, front, `The army of ${faction.name} has reached the fighting at ${nameOf.get(front)}`, [against, front])
      }
    }
  }

  for (const army of armies) {
    if (atWar.has(army.factionId)) continue
    const home = army.faction.isActive ? seat(army.factionId) : null
    const now = home ? march(army, home, edges, stormy) : null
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
