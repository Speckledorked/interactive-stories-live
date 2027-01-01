// A player leading a faction into a war and out of it, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run warOrders.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { RULED, type Ruled, type Ruling } from '../../rule'
import { buildOptimizedWorldSummary, buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { declareWar, orderArmy, refusePeace, seekPeace, warOf, warRoom } from '../../command'
import { factionsLedBy } from '../../factionAccount'
import { applyWorldUpdates } from '../../stateUpdater'
import { sceneTurn, simTurn } from '../../turnClock'
import { tickArmies } from '../armyTick'
import { tickWars } from '../warTick'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

/** One order, as the scene would carry it out. */
const order = <T>(factionId: string, work: (r: Ruling, f: Ruled) => Promise<T>) =>
  prisma.$transaction(async (db) => work({ db, turn: 10 }, await db.faction.findUniqueOrThrow({ where: { id: factionId }, include: RULED })))
const reasons = async (changes: Promise<Array<{ reason: string }>>) => (await changes).map((c) => c.reason)

describeIfDb('commanding a faction in war (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `war-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  beforeEach(() => { told.mockReset(); told.mockResolvedValue({} as any) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  /** Arden leads Vale and knows of all but the Hidden Vault. Ash holds the Gate. */
  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Orders Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10 } })
    const character = (name: string) => prisma.character.create({ data: { campaignId, userId, name, stats: {} } })
    const arden = await character('Arden')
    const faction = (name: string, data: object = {}) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, military: 70, resources: 60, ...data } })
    const vale = await faction('Vale', { leaderCharacterId: arden.id })
    const ash = await faction('Ash')
    const place = async (name: string, ownerFactionId: string | null, known = true) => {
      const { id } = await prisma.location.create({ data: { campaignId, name, ownerFactionId, isDiscovered: true, population: 100 } })
      if (known) await prisma.placeKnowledge.create({ data: { campaignId, characterId: arden.id, locationId: id, asOfTurn: 9, ownerFactionId } })
      return id
    }
    const [hold, ford, gate, vault] = [await place('Valehold', vale.id), await place('Ford', null), await place('Gate', ash.id), await place('Hidden Vault', ash.id, false)]
    for (const [a, b] of [[hold, ford], [ford, gate]].map((e) => [...e].sort())) await prisma.locationAdjacency.create({ data: { campaignId, locationAId: a, locationBId: b, distance: 1 } })
    const ctx = (turn: number, dryRun = false) => ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma }) as any
    return {
      campaignId, arden, vale, ash, hold, ford, gate, vault, character, faction, ctx,
      ruled: (id: string) => prisma.faction.findUniqueOrThrow({ where: { id }, include: RULED }),
      room: async () => (await warRoom(prisma, vale.id))!,
      account: async () => (await factionsLedBy(arden.id))[0].parts.flatMap((p) => p.lines).join('\n'),
      war: () => prisma.war.findFirstOrThrow({ where: { campaignId }, orderBy: { startedTurn: 'desc' }, include: { participants: true } }),
      npc: (name: string, factionId: string, goals: string) =>
        prisma.nPC.create({ data: { campaignId, name, factionId, goals, factionRole: 'MEMBER', disposition: { loyalty: 50, ambition: 40, selfPreservation: 50 } } }),
      loyalty: async (id: string) => ((await prisma.nPC.findUniqueOrThrow({ where: { id } })).disposition as any).loyalty,
      say: (war_order: object, present: string[] = [arden.id], who = 'Vale') => applyWorldUpdates(
        campaignId, { scene_text: '', world_updates: { faction_changes: [{ faction_name_or_id: who, changes: { war_order } }] } } as any, sceneTurn(1), true, undefined, [], present
      ),
    }
  }

  it('goes to war over a place it knows of, sends the army where it likes, and is turned down', async () => {
    const w = await world()
    const soldier = await w.npc('Soldier', w.vale.id, 'a soldier who wants war')
    const farmer = await w.npc('Farmer', w.vale.id, 'the poor')

    expect(await w.account()).toContain('You are at peace')
    await expect(order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.ford }))).rejects.toThrow('Nobody holds Ford')
    await expect(order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.hold }))).rejects.toThrow('already yours')
    await expect(order(w.vale.id, (r, f) => orderArmy(r, f, w.ford))).rejects.toThrow('no army in the field')

    expect(await reasons(order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate })))).toEqual(['Vale declares war on Ash over Gate'])
    await expect(order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))).rejects.toThrow('already at war')
    expect(await prisma.location.findUnique({ where: { id: w.gate } })).toMatchObject({ isContested: true })
    expect(await prisma.factionTie.findFirst({ where: { campaignId: w.campaignId } })).toMatchObject({ type: 'RIVAL' })
    expect([await w.loyalty(soldier.id), await w.loyalty(farmer.id)]).toEqual([56, 44])

    // The army goes to the ford and stays out of it, until told otherwise.
    expect(await order(w.vale.id, (r, f) => orderArmy(r, f, w.ford))).toBe('The army of Vale has its orders: Ford')
    const army = () => prisma.army.findFirst({ where: { factionId: w.vale.id } })
    for (const turn of [11, 12, 13, 14]) await tickArmies(w.ctx(turn))
    expect(await army()).toMatchObject({ locationId: w.ford, nextLocationId: null, turnArrived: null })
    expect(await w.room()).toMatchObject({ orders: 'Ford', army: 'Your army is at Ford.', yours: true, offer: null })
    expect(await w.account()).toContain('Its orders are to hold Ford')
    await order(w.vale.id, (r, f) => orderArmy(r, f, null))
    const seen: string[] = []
    for (const turn of [15, 16, 17]) seen.push(...(await tickArmies(w.ctx(turn))).changes.filter((c) => c.originLocationId === w.gate).map((c) => c.field))
    // Ash is waiting for it there, so it either fights its way in or is beaten back.
    expect(seen.some((field) => ['battle', 'armyArrived'].includes(field))).toBe(true)

    // Ash is in no trouble one turn in, and says no.
    await prisma.faction.updateMany({ where: { campaignId: w.campaignId }, data: { military: 70 } })
    await prisma.war.updateMany({ where: { campaignId: w.campaignId }, data: { momentum: 0, startedTurn: 10 } })
    expect(await order(w.vale.id, (r, f) => seekPeace(r, f))).toHaveLength(1)
    expect((await w.room()).offer).toBe('REFUSED')
    await expect(order(w.vale.id, (r, f) => seekPeace(r, f))).rejects.toThrow('only just turned you down')
    await expect(order(w.vale.id, (r, f) => refusePeace(r, f))).rejects.toThrow('Nobody is offering')
  })

  it('a losing enemy asks for terms, the player hears of it, and peace holds', async () => {
    const w = await world()
    await order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))
    await order(w.vale.id, (r, f) => orderArmy(r, f, w.ford))
    await prisma.war.updateMany({ where: { campaignId: w.campaignId }, data: { momentum: 40, startedTurn: 9 } })
    await tickWars(w.ctx(11, true))
    expect((await w.war()).peaceOfferedById).toBeNull()
    const { changes } = await tickWars(w.ctx(11))
    expect(changes.map((c) => c.field)).toContain('peaceOffered')
    expect((await tickWars(w.ctx(12))).changes.map((c) => c.field)).not.toContain('peaceOffered')
    expect((await w.room()).offer).toBe('THEIRS')

    await order(w.vale.id, (r, f) => refusePeace(r, f))
    expect((await w.room()).offer).toBeNull()
    await prisma.war.updateMany({ where: { campaignId: w.campaignId }, data: { peaceRefused: false } })
    expect(await reasons(order(w.vale.id, (r, f) => seekPeace(r, f)))).toEqual(['Vale and Ash have made peace, and each keeps what it holds', 'Vale and Ash have sworn a truce'])
    expect(await w.war()).toMatchObject({ status: 'RESOLVED', outcome: 'stalemate' })
    expect(await prisma.location.findUnique({ where: { id: w.gate } })).toMatchObject({ isContested: false, ownerFactionId: w.ash.id })
    expect(await w.room()).toBeNull()
    await expect(order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))).rejects.toThrow('too soon')
    // Orders do not outlive the war.
    await tickArmies(w.ctx(13))
    expect(await prisma.faction.findUnique({ where: { id: w.vale.id } })).toMatchObject({ armyOrderId: null })
  })

  it('two players settle it between them, and each is told what the other did', async () => {
    const w = await world()
    const bryn = await w.character('Bryn')
    await prisma.faction.update({ where: { id: w.ash.id }, data: { leaderCharacterId: bryn.id } })
    await w.say({ action: 'DECLARE_WAR', place: 'Gate' })
    await w.say({ action: 'SEEK_PEACE' })
    expect(told).toHaveBeenCalledTimes(2)
    expect(told.mock.calls.every(([n]) => n.actionUrl?.includes(bryn.id))).toBe(true)
    // An order that cannot be carried out is not lost in silence.
    await w.say({ action: 'SEEK_PEACE' })
    expect(told.mock.calls.at(-1)![0]).toMatchObject({ title: 'Vale could not do as you said', message: 'Your offer is already with Ash.' })
    expect((await w.war()).status).toBe('ESCALATING')
    await w.say({ action: 'SEEK_PEACE' }, [bryn.id], 'Ash')
    expect((await w.war()).status).toBe('RESOLVED')
    expect(told.mock.calls.at(-1)![0].actionUrl).toContain(w.arden.id)
  })

  it('the storyteller always knows of a faction a player leads, and what is out of its reach', async () => {
    const w = await world()
    for (let i = 0; i < 25; i++) await w.faction(`Loud ${i}`, { threatLevel: 5 })
    await prisma.faction.update({ where: { id: w.vale.id }, data: { threatLevel: 1, military: 10 } })
    await prisma.factionLaw.create({ data: { factionId: w.vale.id, kind: 'HEAVY_DUES', turnEnacted: 9 } })
    await prisma.war.create({ data: { campaignId: w.campaignId, name: 'Old War', attackerFactionId: w.ash.id, defenderFactionId: w.vale.id, startedTurn: 1, status: 'RESOLVED', outcome: 'stalemate', resolvedTurn: 8 } })
    for (const { worldSummary } of [await buildWorldSummaryForAI(w.campaignId), await buildOptimizedWorldSummary(w.campaignId, 1, [w.arden.id])]) {
      const vale = worldSummary.factions.find((f) => f.name === 'Vale')
      expect(vale?.cannot).toEqual([
        'end heavy dues yet, which only just came in', 'start a war, with so few under arms', 'go back to war with Ash so soon after the last one',
      ])
    }
  })

  it('an offer to a leader who is gone does not stay stuck', async () => {
    const w = await world()
    const bryn = await w.character('Bryn')
    await prisma.faction.update({ where: { id: w.ash.id }, data: { leaderCharacterId: bryn.id, military: 10 } })
    await order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))
    await order(w.vale.id, (r, f) => seekPeace(r, f))
    await prisma.faction.update({ where: { id: w.ash.id }, data: { leaderCharacterId: null } })
    await order(w.vale.id, (r, f) => seekPeace(r, f))
    expect((await w.war()).status).toBe('RESOLVED')
  })

  it('joins a war that is already on, and can go home from it', async () => {
    const w = await world()
    const elm = await w.faction('Elm')
    await prisma.$transaction(async (db) => declareWar({ db, turn: 10 }, await w.ruled(elm.id), { placeId: w.gate }))
    await order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))
    expect((await w.war()).participants).toHaveLength(3)
    expect(await w.room()).toMatchObject({ yours: false, against: ['Ash'], beside: ['Elm'] })
    await order(w.vale.id, (r, f) => seekPeace(r, f))
    expect(await warOf(prisma, w.vale.id)).toBeNull()
    expect((await w.war()).status).toBe('ESCALATING')
  })

  it('never goes to war, or is dragged into one, without its player', async () => {
    const w = await world()
    const pair = [w.vale.id, w.ash.id].sort()
    await prisma.factionTie.create({ data: { campaignId: w.campaignId, factionAId: pair[0], factionBId: pair[1], type: 'RIVAL', since: 1 } })
    await prisma.faction.update({ where: { id: w.vale.id }, data: { military: 95, influence: 95, goal: 'EXPAND' } as any })
    await prisma.faction.update({ where: { id: w.ash.id }, data: { military: 30 } })
    await prisma.location.update({ where: { id: w.gate }, data: { isContested: true } })
    for (let turn = 11; turn < 20; turn++) {
      await tickWars(w.ctx(turn))
      expect(await prisma.war.count({ where: { campaignId: w.campaignId, attackerFactionId: w.vale.id } })).toBe(0)
    }
  })

  it('orders given out loud count only from its leader, and peace only if both sides were there', async () => {
    const w = await world()
    await w.say({ action: 'DECLARE_WAR', place: 'Gate' }, [])
    expect(await prisma.war.count({ where: { campaignId: w.campaignId } })).toBe(0)
    await w.say({ action: 'DECLARE_WAR', place: 'Gate', faction: 'Ash' })
    expect(await w.war()).toMatchObject({ contestedLocationId: w.gate, attackerFactionId: w.vale.id })
    await w.say({ action: 'MARCH', place: 'Ford' })
    expect(await prisma.faction.findUnique({ where: { id: w.vale.id } })).toMatchObject({ armyOrderId: w.ford })
    await w.say({ action: 'FOLLOW_WAR' })
    expect(await prisma.faction.findUnique({ where: { id: w.vale.id } })).toMatchObject({ armyOrderId: null })

    const bryn = await w.character('Bryn')
    await prisma.faction.update({ where: { id: w.ash.id }, data: { leaderCharacterId: bryn.id } })
    await w.say({ action: 'SEEK_PEACE', agreed: true })
    expect(await w.war()).toMatchObject({ status: 'ESCALATING', peaceOfferedById: w.vale.id })
    await w.say({ action: 'SEEK_PEACE', agreed: true }, [w.arden.id, bryn.id])
    expect((await w.war()).status).toBe('RESOLVED')
  })

  it('one war at a time, however many ask at once', async () => {
    const w = await world()
    const tries = await Promise.allSettled([order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate })), order(w.vale.id, (r, f) => declareWar(r, f, { placeId: w.gate }))])
    expect(tries.map((t) => t.status).sort()).toEqual(['fulfilled', 'rejected'])
    await expect(prisma.$transaction(async (db) => seekPeace({ db, turn: 10 }, await w.ruled((await w.faction('Oak')).id)))).rejects.toThrow('not at war')
  })
})
