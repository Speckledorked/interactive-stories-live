// What leaders swear to each other, and what others promise a player, against
// real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run pacts.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellLeaders } from '@/lib/notifications/leader-notices'
import { tellOfBrokenWords } from '@/lib/notifications/pledge-notices'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { canonicalPair } from '../../tieGraph'
import { factionsLedBy } from '../../factionAccount'
import { applyWorldUpdates } from '../../stateUpdater'
import { sceneTurn, simTurn } from '../../turnClock'
import { tickPacts } from '../pactTick'
import { tickPledges } from '../pledgeTick'
import { tickFactionRelationships } from '../relationshipTick'
import { tickWars } from '../warTick'
import { persistWorldEvents } from '../worldEventLog'
import type { WorldChange } from '../types'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('giving a word, and keeping it (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')
  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `pact-${Date.now()}@test.invalid`, password: 'x' } })).id })
  beforeEach(() => { told.mockReset(); told.mockResolvedValue({} as any) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Pact Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10, currentTurnNumber: 1 } })
    const faction = async (name: string, data: object = {}, disposition = {}) => {
      const f = await prisma.faction.create({ data: { campaignId, name, isDiscovered: true, military: 50, resources: 60, goal: 'DEFEND', ...data } })
      const leader = 'leaderCharacterId' in data ? null : await prisma.nPC.create({
        data: { campaignId, name: `Lord of ${name}`, factionId: f.id, factionRole: 'LEADER', importance: 4, disposition: { loyalty: 60, ambition: 50, selfPreservation: 40, ...disposition } },
      })
      return { ...f, leaderId: leader?.id }
    }
    const hero = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {} } })
    const tie = async (a: string, b: string, type: 'ALLY' | 'RIVAL') => {
      const { aId, bId } = canonicalPair(a, b)!
      await prisma.factionTie.create({ data: { campaignId, factionAId: aId, factionBId: bId, type, since: 1 } })
    }
    const ctx = (turn: number) => ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma }) as any
    const war = (attackerFactionId: string, defenderFactionId: string) => prisma.war.create({
      data: {
        campaignId, name: 'War', attackerFactionId, defenderFactionId, startedTurn: 10,
        participants: { create: [{ factionId: attackerFactionId, side: 'ATTACKER', joinedTurn: 10 }, { factionId: defenderFactionId, side: 'DEFENDER', joinedTurn: 10 }] },
      },
    })
    const log = async (turn: number, changes: WorldChange[]) => (await persistWorldEvents(campaignId, simTurn(turn), changes)).events
    return {
      campaignId, hero, faction, tie, ctx, war, log,
      pacts: () => prisma.pact.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } }),
      causesOf: async (type: string) => {
        const { id } = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type } })
        const links = await prisma.worldEventCause.findMany({ where: { eventId: id } })
        return (await prisma.worldEvent.findMany({ where: { id: { in: links.map((l) => l.causeId) } } })).map((e) => e.type)
      },
      turn: async (n: number) => { const { changes } = await tickPacts(ctx(n)); await log(n, changes); return changes },
      scene: (n: number) => prisma.worldMeta.update({ where: { campaignId }, data: { currentTurnNumber: n } }),
      say: (world_updates: object) => applyWorldUpdates(campaignId, { scene_text: '', world_updates } as any, sceneTurn(1), true, undefined, [], [hero.id]),
    }
  }
  const fields = (changes: Array<{ field: string }>) => changes.map((c) => c.field)

  it('friends with a common enemy swear to defend each other, and one comes when called', async () => {
    const w = await world()
    const [ash, vale, thorn] = [await w.faction('Ash'), await w.faction('Vale'), await w.faction('Thorn')]
    await w.tie(ash.id, vale.id, 'ALLY')
    await w.tie(ash.id, thorn.id, 'RIVAL')
    await w.tie(vale.id, thorn.id, 'RIVAL')
    expect(fields(await w.turn(10))).toEqual(['pactMade'])
    expect(await w.pacts()).toMatchObject([{ kind: 'AID', status: 'STANDING' }])

    const war = await w.war(thorn.id, ash.id)
    expect(fields(await w.turn(11))).toEqual(['pactCalled'])
    expect((await buildWorldSummaryForAI(w.campaignId)).worldSummary.pacts![0]).toContain('CALLED ON: Vale')
    const [came] = await w.turn(12)
    expect(came).toMatchObject({ field: 'warJoined', entityName: 'Vale', reason: 'Vale joins the war against Thorn, keeping its word to Ash' })
    expect(await prisma.warParticipant.count({ where: { warId: war.id, factionId: vale.id, side: 'DEFENDER' } })).toBe(1)
    // Why it came can be followed back to what was sworn.
    expect(await w.causesOf('faction.warJoined')).toContain('faction.pactMade')
  })

  it('one who will not come has broken its word, and those who hear of it cool toward it', async () => {
    const w = await world()
    const [ash, vale, thorn, moor] = [await w.faction('Ash'), await w.faction('Vale', {}, { loyalty: 20 }), await w.faction('Thorn'), await w.faction('Moor')]
    await prisma.pact.create({ data: { campaignId: w.campaignId, kind: 'AID', byFactionId: ash.id, toFactionId: vale.id, sinceTurn: 1, untilTurn: 30 } })
    await w.tie(moor.id, vale.id, 'ALLY')
    await w.war(thorn.id, ash.id)
    await w.turn(11)
    expect(fields(await w.turn(12))).toEqual(['pactBroken'])
    expect(await w.pacts()).toMatchObject([{ status: 'BROKEN', brokenById: vale.id }])

    // Both inward and steady, so nothing but the broken word parts them.
    const event = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'faction.pactBroken' } })
    const typeOf = async (a: string, b: string) => {
      const { aId, bId } = canonicalPair(a, b)!
      return (await prisma.factionTie.findUnique({ where: { factionAId_factionBId: { factionAId: aId, factionBId: bId } } }))?.type
    }
    await tickFactionRelationships(w.ctx(13))
    expect([await typeOf(ash.id, vale.id), await typeOf(moor.id, vale.id)]).toEqual(['RIVAL', 'ALLY'])
    await prisma.eventWitness.create({ data: { campaignId: w.campaignId, worldEventId: event.id, npcId: moor.leaderId, grade: 'TOLD', turnNumber: 13 } })
    const { changes } = await tickFactionRelationships(w.ctx(14))
    expect(await typeOf(moor.id, vale.id)).toBeUndefined()
    expect(changes.map((c) => c.reason)).toContain('Moor no longer counts Vale an ally, having heard that it broke its word')
    // And nobody who knows will swear anything to it.
    expect(fields(await w.turn(15))).not.toContain('pactMade')
  })

  it('a truce holds back a war, unless the leader is somebody who breaks them', async () => {
    const run = async (disposition: object) => {
      const w = await world()
      const thorn = await w.faction('Thorn', { goal: 'EXPAND', military: 90, resources: 90, influence: 80, stability: 80, threatLevel: 5 }, { ambition: 90, selfPreservation: 10, ...disposition })
      const ash = await w.faction('Ash', { military: 72, stability: 60, threatLevel: 1 })
      await prisma.location.create({ data: { campaignId: w.campaignId, name: 'Gate', ownerFactionId: ash.id, isContested: true } })
      await w.tie(thorn.id, ash.id, 'RIVAL')
      await prisma.pact.create({ data: { campaignId: w.campaignId, kind: 'TRUCE', byFactionId: ash.id, toFactionId: thorn.id, sinceTurn: 1, untilTurn: 30 } })
      const { changes } = await tickWars(w.ctx(11))
      await w.log(11, changes)
      return { w, changes }
    }
    expect((await run({ loyalty: 60 })).changes).toEqual([])
    const { w, changes } = await run({ loyalty: 10 })
    expect(fields(changes)).toEqual(['pactBroken', 'warDeclared'])
    expect(await w.causesOf('faction.warDeclared')).toContain('faction.pactBroken')
  })

  it('runs its course, and is remembered kindly', async () => {
    const w = await world()
    const [ash, thorn] = [await w.faction('Ash'), await w.faction('Thorn')]
    await prisma.pact.create({ data: { campaignId: w.campaignId, kind: 'TRUCE', byFactionId: ash.id, toFactionId: thorn.id, sinceTurn: 1, untilTurn: 12 } })
    expect(await w.turn(11)).toEqual([])
    expect((await w.turn(12)).map((c) => c.reason)).toEqual(['Ash and Thorn kept a truce to its end'])
    expect(await prisma.npcTie.count({ where: { campaignId: w.campaignId, type: 'ALLY' } })).toBe(1)
  })

  it('a player swears for the faction they lead, and is held to it by their own silence', async () => {
    const w = await world()
    const vale = await w.faction('Vale', { leaderCharacterId: w.hero.id })
    const [ash, thorn] = [await w.faction('Ash'), await w.faction('Thorn')]
    await w.tie(vale.id, ash.id, 'ALLY')
    const order = (pact_order: object) => w.say({ faction_changes: [{ faction_name_or_id: 'Vale', changes: { pact_order } }] })
    const account = async () => (await factionsLedBy(w.hero.id))[0].parts.flatMap((p) => p.lines).join('\n')

    // Asked to their face, and still haggling.
    await order({ action: 'OFFER', kind: 'AID', faction: 'Ash', agreed: false })
    expect(await w.pacts()).toEqual([])
    await order({ action: 'OFFER', kind: 'AID', faction: 'Ash' })
    expect(await account()).toContain('You and Ash have sworn to come to each other’s defense.')
    await order({ action: 'OFFER', kind: 'AID', faction: 'Thorn' })
    expect((await w.pacts()).map((p) => p.status)).toEqual(['STANDING', 'REFUSED'])

    await w.war(thorn.id, ash.id)
    const called = await w.turn(11)
    await tellLeaders(w.campaignId, called)
    expect(told.mock.calls.at(-1)![0]).toMatchObject({ title: 'You are called on', userId })
    expect(await account()).toContain('It is under attack and has called on you')
    // Any number of world turns can pass while nobody plays.
    expect(fields([...(await w.turn(12)), ...(await w.turn(20))])).toEqual([])
    await w.scene(4)
    const broken = await w.turn(21)
    expect(fields(broken)).toEqual(['pactBroken'])
    await tellLeaders(w.campaignId, broken)
    expect(told.mock.calls.at(-1)![0]).toMatchObject({ title: 'Your word is broken' })
    const hero = await prisma.character.findUniqueOrThrow({ where: { id: w.hero.id }, include: { factionStandings: true } })
    expect(hero.factionStandings).toMatchObject([{ factionId: ash.id, value: -1 }])
    expect((hero.relationships as any)[ash.leaderId!].trust).toBeLessThan(0)
  })

  it('answers an offer, keeps its word by joining the war, and breaks it by starting one', async () => {
    const w = await world()
    const vale = await w.faction('Vale', { leaderCharacterId: w.hero.id, military: 20 })
    const [ash, thorn] = [await w.faction('Ash', { military: 90 }), await w.faction('Thorn')]
    await w.tie(vale.id, ash.id, 'ALLY')
    await w.tie(vale.id, thorn.id, 'RIVAL')
    const lead = (changes: object) => w.say({ faction_changes: [{ faction_name_or_id: 'Vale', changes }] })
    const offers = await w.turn(10)
    expect(offers.map((c) => c.reason)).toEqual(['Ash offers to defend Vale'])
    expect(await w.turn(11)).toEqual([])
    await lead({ pact_order: { action: 'ACCEPT', faction: 'Ash' } })
    expect(await w.pacts()).toMatchObject([{ kind: 'GUARANTEE', status: 'STANDING', byFactionId: ash.id, toFactionId: vale.id }])

    await prisma.faction.update({ where: { id: vale.id }, data: { military: 80 } })
    await lead({ war_order: { action: 'DECLARE_WAR', faction: 'Ash' } })
    expect(await w.pacts()).toMatchObject([{ status: 'BROKEN', brokenById: vale.id }])
    expect(await prisma.war.count({ where: { campaignId: w.campaignId, attackerFactionId: vale.id } })).toBe(1)
    // They know what they did.
    expect(told.mock.calls.map(([n]) => n.title)).not.toContain('Your word is broken')
  })

  it('holds somebody to what they promised a character', async () => {
    const w = await world()
    const npc = (name: string, loyalty: number) => prisma.nPC.create({ data: { campaignId: w.campaignId, name, disposition: { loyalty, ambition: 50, selfPreservation: 50 } } })
    const [mira, joss] = [await npc('Mira', 60), await npc('Joss', 5)]
    const promise = (by: string, description: string, action = 'make') =>
      w.say({ pc_changes: [{ character_name_or_id: 'Arden', changes: { promise_changes: [{ action, by, description, due_in_days: 2 }] } }] })
    await promise('Mira', 'Bring the ledger')
    await promise('Joss', 'Stand watch at the bridge')
    expect(await prisma.pledge.count({ where: { campaignId: w.campaignId } })).toBe(0)
    expect(await prisma.npcPledge.count({ where: { campaignId: w.campaignId, status: 'OPEN' } })).toBe(2)

    await prisma.worldMeta.update({ where: { campaignId: w.campaignId }, data: { totalElapsedGameHours: 500, currentTurnNumber: 2 } })
    const { changes } = await tickPledges(w.ctx(11))
    expect(changes).toMatchObject([{ field: 'promiseBroken', entityId: joss.id, relatedIds: [w.hero.id] }])
    expect(await prisma.debt.findMany({ where: { characterId: w.hero.id } })).toMatchObject([{ direction: 'OWED_TO_CHARACTER', counterpartyId: joss.id }])
    await tellOfBrokenWords(w.campaignId)
    await tellOfBrokenWords(w.campaignId)
    expect(told.mock.calls.map(([n]) => n.title)).toEqual(['Joss did not keep their word'])

    const heroNow = (await buildWorldSummaryForAI(w.campaignId)).worldSummary.characters.find((c) => c.name === 'Arden')!
    expect(heroNow.promised!.join(' ')).toMatch(/Mira, DUE NOW, and they mean to keep it.*|.*Joss, BROKEN/)
    await promise('Mira', 'Bring the ledger', 'keep')
    expect(await prisma.npcPledge.findMany({ where: { campaignId: w.campaignId, npcId: mira.id } })).toMatchObject([{ status: 'KEPT' }])
  })
})
