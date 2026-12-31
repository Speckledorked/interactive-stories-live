// Whoever a player character owes remembers it, and asks when they need to.
//
// A favor is called in for something happening to whoever is owed: a war, a
// ruined home, an empty purse, a rival. At most one is hanging over a
// character at a time. World turns pass while nobody plays, so only scenes
// count toward having ignored it.
//
// roster-exempt: what is owed is remembered by whoever is owed it, simulated
// this turn or not.

import type { Prisma } from '@prisma/client'
import { TIME_TO_ANSWER, callIn, settleFavor, whatTheyWant, type Debtor, type Trouble } from '../favors'
import { regard, regardMap, STRONG_FEELING, type RegardMap } from '../regard'
import { TIE_INCLUDE, edgesFromNpcRows, factionTies } from '../tieGraph'
import { NEUTRAL_DISPOSITION, parseDisposition } from './npcDispositionTick'
import { whoHeardOfDeaths } from './pledgeTick'
import { band, findRivalIds, stableHash, type TickContext, type TickHandlerResult, type WorldChange } from './types'

/** Scenes before anybody brings up what they did for you. */
const DECENT_INTERVAL = 3
const PRESSED_PCT = 40
const PLAIN_PCT = 8
const IN_RUINS = 25
const BADLY_HURT = 3

export async function tickFavors(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber: turn } = ctx
  if (ctx.dryRun) return { changes: [] }
  const debts = await db.debt.findMany({
    where: { campaignId, status: 'OUTSTANDING', direction: 'OWED_BY_CHARACTER', counterpartyId: { not: null }, character: { isAlive: true } },
    include: { character: { select: { id: true, name: true, relationships: true, locationId: true } } }, orderBy: { id: 'asc' },
  })
  if (debts.length === 0) return { changes: [] }
  const scene = (await db.worldMeta.findUnique({ where: { campaignId }, select: { currentTurnNumber: true } }))?.currentTurnNumber ?? 0
  const owedIds = debts.map((d) => d.counterpartyId!)
  const [people, factions, wars] = await Promise.all([
    db.nPC.findMany({ where: { id: { in: owedIds } }, select: { id: true, isAlive: true, harm: true, disposition: true, factionId: true, location: { select: { name: true, conditionScore: true, isDiscovered: true } } } }),
    db.faction.findMany({ where: { campaignId }, include: TIE_INCLUDE }),
    db.war.findMany({ where: { campaignId, status: 'ESCALATING' }, select: { participants: { select: { factionId: true, side: true } } }, orderBy: { startedTurn: 'asc' } }),
  ])
  const ties = edgesFromNpcRows(await db.npcTie.findMany({ where: { campaignId, OR: [{ npcAId: { in: owedIds } }, { npcBId: { in: owedIds } }] } }))
  const rivals = new Map((await db.nPC.findMany({
    where: { id: { in: ties.filter((t) => t.type === 'RIVAL').flatMap((t) => [t.aId, t.bId]) }, isAlive: true, isDiscovered: true }, select: { id: true, name: true },
  })).map((n) => [n.id, n.name]))
  const faction = (id: string | null) => factions.find((f) => f.id === id)
  const heardOf = await whoHeardOfDeaths(ctx, people.filter((n) => !n.isAlive).map((n) => n.id))

  const changes: WorldChange[] = []
  const feelings = new Map<string, RegardMap>()
  const debtor = (d: (typeof debts)[number]): Debtor => {
    const relationships = feelings.get(d.characterId) ?? { ...regardMap(d.character.relationships) }
    feelings.set(d.characterId, relationships)
    return { campaignId, character: d.character, relationships }
  }
  const pressed = new Set(debts.filter((d) => d.calledTurn !== null).map((d) => d.characterId))

  for (const d of debts) {
    const npc = people.find((n) => n.id === d.counterpartyId)
    const f = d.counterpartyType === 'faction' ? faction(d.counterpartyId) : undefined
    if (npc ? !npc.isAlive : !f?.isActive) {
      // It dies with them, once whoever owes it has heard.
      if (npc && !heardOf(npc.id, d.characterId)) continue
      await settleFavor(db, debtor(d), d, 'LAPSED', npc ? `${d.counterpartyName} is dead.` : `${d.counterpartyName} is no more.`, scene)
      continue
    }
    if (d.calledTurn !== null) {
      if (scene < d.calledAtScene! + TIME_TO_ANSWER || turn - d.calledTurn < 2) continue
      changes.push(...(await settleFavor(db, debtor(d), d, 'IGNORED', 'They were never answered.', scene)))
      continue
    }
    if (pressed.has(d.characterId) || scene < d.turnCreated + DECENT_INTERVAL) continue
    const side = f ?? faction(npc!.factionId)
    // Nobody calls themselves in.
    if (side?.leaderCharacterId === d.characterId) continue
    const want = whatTheyWant(troubleOf(d, npc, f, side), d.counterpartyName)
    if (!want || stableHash(`${turn}:${d.id}:favor`) % 100 >= (want.urgent ? PRESSED_PCT : PLAIN_PCT)) continue
    pressed.add(d.characterId)
    changes.push(...(await callIn(db, debtor(d), d, want.asks, turn, scene, want)))
  }
  for (const [id, relationships] of feelings) {
    await db.character.update({ where: { id }, data: { relationships: relationships as unknown as Prisma.InputJsonObject } })
  }
  return { changes }

  function troubleOf(d: (typeof debts)[number], npc: (typeof people)[number] | undefined, f: ReturnType<typeof faction>, side: ReturnType<typeof faction>): Trouble {
    const known = (id: string | undefined) => { const x = faction(id ?? null); return x?.isActive && x.isDiscovered ? x.name : null }
    const fight = side && wars.flatMap(({ participants: p }) => {
      const ours = p.find((x) => x.factionId === side.id)
      const enemy = ours && p.find((x) => x.side !== ours.side)
      return enemy ? [enemy.factionId] : []
    })[0]
    const nature = npc && (parseDisposition(npc.disposition) ?? NEUTRAL_DISPOSITION)
    const place = npc?.location
    return {
      levy: d.lawId !== null,
      war: side && fight ? { ours: side.isDiscovered ? side.name : 'their people', oursId: side.id, enemy: known(fight), enemyId: fight } : null,
      home: place && place.isDiscovered && place.conditionScore < IN_RUINS ? place.name : null,
      hurt: (npc?.harm ?? 0) >= BADLY_HURT,
      rival: npc
        ? ties.filter((t) => t.type === 'RIVAL' && [t.aId, t.bId].includes(npc.id)).map((t) => rivals.get(t.aId === npc.id ? t.bId : t.aId)).find(Boolean) ?? null
        : findRivalIds(factionTies(f!)).map(known).find(Boolean) ?? null,
      poor: f ? band(f.resources) === 'LOW' : false,
      bitter: npc ? regard(regardMap(d.character.relationships)[npc.id]) <= -STRONG_FEELING : false,
      driven: nature ? band(nature.ambition) === 'HIGH' : false,
    }
  }
}
