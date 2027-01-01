// src/lib/game/tick/offerTick.ts
//
// People the party knows ask for help with what has happened to them
// (offers.ts). Reads events already written, so word is always a turn behind.
// Runs right after tickQuests, which settles who is still there to ask.

// roster-exempt: driven by recent events and the quests already open.

import { played } from '../present'
import { clashes, offerFrom, overNow, rewardFrom, BETWEEN, BUSY, MOST_OPEN, PATIENCE, type Known, type NeedKind, type Offer } from '../offers'
import { regard, regardMap, STRONG_FEELING } from '../regard'
import { questObjectiveKey } from '../quests'
import { appendBounded, QUEST_PROGRESS_BOUNDS } from '../textAppend'
import { STABLE_MIN } from './locationConditionTick'
import { whoHeardOfDeaths } from './pledgeTick'
import { band, type TickContext, type TickHandlerResult, type WorldChange } from './types'

/** How many turns back something is still worth asking about. */
const LATELY = 4
/** Standing at or below this, and nobody asks. */
const UNWELCOME = -2

const WORTH_ASKING = ['location.supply', 'location_condition.conditionScore', 'location_population.populationFlight', 'faction.warDeclared', 'npc.isAlive', 'faction.resources']

export async function tickOffers(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber: turn } = ctx
  const party = await db.character.findMany({
    where: { campaignId, isAlive: true, ...played(campaignId) }, orderBy: { id: 'asc' },
    select: { id: true, locationId: true, relationships: true, factionStandings: { select: { factionId: true, value: true } } },
  })
  const open = await db.quest.findMany({
    where: { campaignId, status: { in: ['OFFERED', 'ACTIVE'] } }, orderBy: { createdAt: 'asc' },
    select: {
      id: true, name: true, status: true, needKind: true, needTargetId: true, offeredTurn: true, progressLog: true, updatedAt: true,
      givenByNpc: { select: { isAlive: true } }, givenByFaction: { select: { isActive: true } },
    },
  })

  const changes: WorldChange[] = []
  const stillOpen: typeof open = []
  for (const quest of open) {
    const over = quest.needKind ? await isOver(ctx, quest.needKind, quest.needTargetId!) : null
    const gone = quest.status === 'OFFERED' && ((quest.givenByNpc && !quest.givenByNpc.isAlive) || (quest.givenByFaction && !quest.givenByFaction.isActive))
    const why = over ?? (quest.status !== 'OFFERED' ? null : gone ? 'Nobody is asking any more.' : turn - (quest.offeredTurn ?? turn) >= PATIENCE ? 'They have stopped waiting for an answer.' : null)
    if (!why || (quest.status === 'ACTIVE' && quest.progressLog?.includes(why))) {
      stillOpen.push(quest)
      continue
    }
    const lapsed = quest.status === 'OFFERED'
    // A job the party has taken on is theirs to close. They are only told.
    if (!lapsed) stillOpen.push(quest)
    if (!ctx.dryRun) {
      const { count } = await db.quest.updateMany({
        where: { id: quest.id, status: quest.status, updatedAt: quest.updatedAt },
        data: { progressLog: appendBounded(quest.progressLog, why, QUEST_PROGRESS_BOUNDS), ...(lapsed ? { status: 'LAPSED', resolvedAt: new Date() } : {}) },
      })
      if (count === 0) continue
    }
    if (lapsed) changes.push({
      entityType: 'QUEST', entityId: quest.id, entityName: quest.name, campaignId, field: 'lapsed', previousValue: 'OFFERED', newValue: 'LAPSED',
      reason: `"${quest.name}" came to nothing. ${why}`, significant: false, importance: 'MINOR',
    })
  }

  if (party.length === 0 || stillOpen.filter((q) => q.status === 'OFFERED').length >= MOST_OPEN || stillOpen.filter((q) => q.status === 'ACTIVE').length >= BUSY) return { changes }
  const last = await db.quest.findFirst({ where: { campaignId, offeredTurn: { not: null } }, orderBy: { offeredTurn: 'desc' }, select: { offeredTurn: true } })
  if (last && turn - last.offeredTurn! < BETWEEN) return { changes }

  const events = await db.worldEvent.findMany({
    where: {
      campaignId, turnNumber: { gte: turn - LATELY, lt: turn }, significant: true, type: { in: WORTH_ASKING },
      // What the party did or saw in a scene needs no message about it.
      origin: { not: 'sceneResolution' }, questsRaised: { none: {} },
    },
    orderBy: [{ turnNumber: 'desc' }, { id: 'asc' }], take: 60,
    select: { id: true, type: true, targetId: true, relatedIds: true, previousValue: true, newValue: true, importance: true },
  })
  if (events.length === 0) return { changes }

  const known = await asThePartyKnowsIt(ctx, party, events.flatMap((e) => (e.type === 'npc.isAlive' ? [e.targetId] : [])))
  const standing = new Set(party.flatMap((c) => c.locationId ?? []))
  const near = (offer: Offer) => known.people.some((p) => p.id === offer.asker.id && p.locationId && standing.has(p.locationId))
  const options = events.flatMap((event) => {
    const offer = offerFrom(event, known)
    return offer && !clashes(offer, stillOpen) ? [{ event, offer }] : []
  })
  const weigh = (o: (typeof options)[number]) => (o.event.importance === 'MAJOR' ? 2 : 0) + (near(o.offer) ? 1 : 0)
  options.sort((a, b) => weigh(b) - weigh(a))

  for (const { event, offer } of options) {
    const objectiveKey = questObjectiveKey(offer.name)
    const taken = await db.quest.findFirst({
      where: { campaignId, OR: [{ name: { equals: offer.name, mode: 'insensitive' } }, ...(objectiveKey ? [{ objectiveKey }] : [])] }, select: { id: true },
    })
    // The party has been asked this before. Once is enough.
    if (taken) continue
    const reward = rewardFrom(offer.asker, known.powers, event.importance === 'MAJOR')
    // A scene can be writing quests too. Losing that race must not cost the turn.
    const [quest] = ctx.dryRun ? [{ id: 'dry-run' }] : await db.quest.createManyAndReturn({
      skipDuplicates: true,
      data: {
        campaignId, name: offer.name, description: offer.description, objective: offer.objective, objectiveKey, status: 'OFFERED',
        givenBy: offer.asker.name, givenByNpcId: offer.asker.kind === 'npc' ? offer.asker.id : null, givenByFactionId: offer.asker.kind === 'faction' ? offer.asker.id : null,
        reward: reward.text, rewardGold: reward.gold, needKind: offer.kind, needTargetId: offer.targetId, offeredTurn: turn, causeEventId: event.id,
      },
      select: { id: true },
    })
    if (!quest) continue
    changes.push({
      entityType: 'QUEST', entityId: quest.id, entityName: offer.name, campaignId, field: 'offered', previousValue: 'none', newValue: 'OFFERED',
      reason: `${offer.asker.name} is asking for help: ${offer.objective}`, relatedIds: [offer.asker.id], causes: [{ eventId: event.id }],
      significant: true, importance: 'NORMAL',
    })
    break
  }
  return { changes }
}

/** What to say when the trouble behind a quest is over, or null while it is not. */
async function isOver({ db }: TickContext, kind: string, targetId: string): Promise<string | null> {
  switch (kind as NeedKind) {
    case 'ROAD': {
      const route = await db.supplyRoute.findUnique({ where: { id: targetId }, select: { isBlockaded: true } })
      return route?.isBlockaded ? null : overNow(kind, {})
    }
    case 'RUIN': case 'FLIGHT': {
      const place = await db.location.findUnique({ where: { id: targetId }, select: { name: true, conditionScore: true } })
      return place && place.conditionScore < STABLE_MIN ? null : overNow(kind, { place: place?.name })
    }
    case 'WAR': {
      const war = await db.war.findUnique({ where: { id: targetId }, select: { status: true } })
      return war?.status === 'ESCALATING' ? null : overNow(kind, {})
    }
    case 'STORES': {
      const power = await db.faction.findUnique({ where: { id: targetId }, select: { name: true, resources: true } })
      return power && band(power.resources) === 'LOW' ? null : overNow(kind, { power: power?.name })
    }
    default: return null
  }
}

async function asThePartyKnowsIt(
  ctx: TickContext,
  party: Array<{ id: string; relationships: unknown; factionStandings: Array<{ factionId: string; value: number }> }>,
  dead: string[]
): Promise<Known> {
  const { db, campaignId } = ctx
  const found = { campaignId, isDiscovered: true }
  const [places, powers, people, wars, deceased, heard] = await Promise.all([
    db.location.findMany({ where: found, select: { id: true, name: true, conditionScore: true, ownerFactionId: true } }),
    db.faction.findMany({ where: { ...found, isActive: true }, select: { id: true, name: true, resources: true, leaderCharacterId: true } }),
    db.nPC.findMany({
      where: { ...found, isAlive: true }, orderBy: [{ importance: 'desc' }, { id: 'asc' }],
      select: { id: true, name: true, locationId: true, factionId: true, factionRole: true, importance: true },
    }),
    db.war.findMany({ where: { campaignId, status: 'ESCALATING' }, select: { id: true, attackerFactionId: true, defenderFactionId: true } }),
    dead.length === 0 ? [] : db.nPC.findMany({
      where: { ...found, id: { in: dead }, isAlive: false, importance: { gte: 3 } },
      select: {
        id: true, name: true, factionId: true,
        tiesAsA: { where: { type: 'ALLY' }, select: { npcBId: true } }, tiesAsB: { where: { type: 'ALLY' }, select: { npcAId: true } },
      },
    }),
    whoHeardOfDeaths(ctx, dead),
  ])
  // Nobody asks a party every one of whom they have cause to hate.
  const everybody = (test: (c: (typeof party)[number]) => boolean) => party.every(test)
  const hostile = new Set([
    ...powers.filter((f) => everybody((c) => (c.factionStandings.find((s) => s.factionId === f.id)?.value ?? 0) <= UNWELCOME)).map((f) => f.id),
    ...people.filter((p) => everybody((c) => regard(regardMap(c.relationships)[p.id]) <= -STRONG_FEELING)).map((p) => p.id),
  ])
  return {
    places: new Map(places.map((p) => [p.id, p])), powers: new Map(powers.map((f) => [f.id, f])), people, hostile,
    wars: new Map(wars.map((w) => [`${w.attackerFactionId}:${w.defenderFactionId}`, w.id])),
    mourners: new Map(deceased.filter((d) => party.some((c) => heard(d.id, c.id))).map((d) => [d.id, {
      name: d.name, factionId: d.factionId, friends: [...d.tiesAsA.map((t) => t.npcBId), ...d.tiesAsB.map((t) => t.npcAId)],
    }])),
  }
}
