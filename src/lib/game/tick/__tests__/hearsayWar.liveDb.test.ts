// A lie, told at the table, starting a war: persistWorldEvents, then
// tickInformation, then tickWars, against real Postgres. Also the leader-tie
// read in tickFactionRelationships. Opt-in, like the other liveDb tests:
//
//   RUN_DB_TESTS=1 npx vitest run hearsayWar.liveDb

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { persistWorldEvents } from '../worldEventLog'
import { tickFactionAmbitions } from '../ambitionTick'
import { tickEconomy } from '../economyTick'
import { tickFactions } from '../factionTick'
import { tickInformation } from '../informationTick'
import { tickFactionRelationships } from '../relationshipTick'
import { tickWars } from '../warTick'
import { sceneWorldChange } from '../../worldUpdaters/sceneWorldEvents'
import { simTurn } from '@/lib/game/turnClock'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('hearsay and leaders (real database)', () => {
  const prisma = new PrismaClient()
  let campaignId: string
  const ctx = (turn: number) =>
    ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma }) as const

  /** Two factions with their leaders, and a personal or political tie between them. */
  async function makePair(goal: 'EXPAND' | 'DEFEND') {
    const [a, b] = await Promise.all(
      ['Iron Court', 'Ash'].map((name) =>
        prisma.faction.create({ data: { campaignId, name, goal, military: 80, influence: 60, stability: 90 } })
      )
    )
    const [leaderA, leaderB] = await Promise.all(
      [a, b].map((f) =>
        prisma.nPC.create({
          data: {
            campaignId, name: `Leader of ${f.name}`, factionId: f.id, factionRole: 'LEADER', importance: 5,
            disposition: { selfPreservation: 40, loyalty: 50, ambition: 90 },
          },
        })
      )
    )
    return { a, b, leaderA, leaderB }
  }
  const ordered = (x: string, y: string) => (x < y ? [x, y] : [y, x])

  beforeEach(async () => {
    const campaign = await prisma.campaign.create({
      data: { title: 'Hearsay Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' },
    })
    campaignId = campaign.id
  })
  afterEach(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
  })
  afterAll(() => prisma.$disconnect())

  it('a rumor that a feared rival is failing reaches a leader and starts the war', async () => {
    const { a, b } = await makePair('EXPAND')
    await prisma.faction.update({ where: { id: b.id }, data: { threatLevel: 5 } })
    // Only Ash has ground to lose, so only Iron Court can be the attacker.
    await prisma.location.create({ data: { campaignId, name: 'The Keep', ownerFactionId: b.id, isContested: true } })
    const [factionAId, factionBId] = ordered(a.id, b.id)
    await prisma.factionTie.create({ data: { campaignId, factionAId, factionBId, type: 'RIVAL', since: 1 } })

    await tickWars(ctx(9))
    expect(await prisma.war.count({ where: { campaignId } })).toBe(0) // Ash is too frightening

    await persistWorldEvents(campaignId, simTurn(9), [
      sceneWorldChange(campaignId, 'FACTION', b.id, b.name, 'rumor', '(none)', 'WEAK', 'Word is going around that Ash is falling apart'),
    ])
    await tickInformation(ctx(12))
    // Whether the telling was bent on the way is a seeded roll on random
    // ids; pin it, so this tests the path and not the roll.
    await prisma.eventWitness.updateMany({ where: { campaignId }, data: { distorted: false, distortionFlavor: null } })

    // Somebody who has seen through it does not march on it.
    const rumor = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'faction.rumor' } })
    const leaders = await prisma.nPC.findMany({ where: { campaignId } })
    const lie = await prisma.lie.create({
      data: {
        campaignId, kind: 'FACTION_WEAK', factionId: b.id, claim: 'Ash is falling apart.', truth: 'It is not.', eventId: rumor.id,
        liarId: leaders.find((l) => l.factionId === b.id)!.id,
        hearers: { create: { npcId: leaders.find((l) => l.factionId === a.id)!.id, seenThrough: true } },
      },
    })
    await tickWars(ctx(13))
    expect(await prisma.war.count({ where: { campaignId } })).toBe(0)
    await prisma.lieHearer.updateMany({ where: { lieId: lie.id }, data: { seenThrough: false } })

    const { changes } = await tickWars(ctx(13))
    expect(await prisma.war.findMany({ where: { campaignId }, select: { attackerFactionId: true } })).toEqual([
      { attackerFactionId: a.id },
    ])
    expect(changes.find((c) => c.field === 'warDeclared')?.reason).toContain('falling apart')
  })

  it('a grudge between leaders keeps two peaceable factions from allying', async () => {
    const { leaderA, leaderB } = await makePair('DEFEND')
    const [npcAId, npcBId] = ordered(leaderA.id, leaderB.id)
    await prisma.npcTie.create({ data: { campaignId, npcAId, npcBId, type: 'RIVAL', since: 1 } })

    await tickFactionRelationships(ctx(3))
    expect(await prisma.factionTie.count({ where: { campaignId } })).toBe(0)

    await prisma.npcTie.deleteMany({ where: { campaignId } })
    await tickFactionRelationships(ctx(4))
    expect(await prisma.factionTie.findMany({ where: { campaignId }, select: { type: true } })).toEqual([{ type: 'ALLY' }])
  })
  /** `leader` hears that `about` is failing, or thriving. */
  async function hears(leader: { id: string }, about: { id: string; name: string }, claim: 'WEAK' | 'STRONG', turn: number) {
    await persistWorldEvents(campaignId, simTurn(turn), [sceneWorldChange(campaignId, 'FACTION', about.id, about.name, 'rumor', '(none)', claim, `Word about ${about.name}`)])
    const { id } = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'faction.rumor', targetId: about.id, turnNumber: turn } })
    await prisma.eventWitness.create({ data: { campaignId, worldEventId: id, npcId: leader.id, grade: 'TOLD', turnNumber: turn } })
    return id
  }
  /** The ids of the news a change says it followed from. */
  const news = (changes: Array<{ causes?: Array<{ eventId?: string }> }>) => changes.flatMap((c) => c.causes ?? []).flatMap((c) => c.eventId ?? [])

  it('a rumor of ruin ends an alliance, and an untrue good name can win one', async () => {
    const { a, b, leaderA } = await makePair('DEFEND')
    await tickFactionRelationships(ctx(3))
    const ties = () => prisma.factionTie.findMany({ where: { campaignId }, select: { type: true } })
    expect(await ties()).toEqual([{ type: 'ALLY' }])

    const rumor = await hears(leaderA, b, 'WEAK', 4)
    const { changes } = await tickFactionRelationships(ctx(5))
    expect(await ties()).toEqual([])
    expect(changes[0].reason).toContain('Iron Court has heard that Ash is falling apart')
    expect(news(changes)).toEqual([rumor])

    // Ash really is failing now, and Iron Court has just been told otherwise.
    await prisma.faction.update({ where: { id: b.id }, data: { stability: 5 } })
    const praise = await hears(leaderA, b, 'STRONG', 6)
    const again = await tickFactionRelationships(ctx(7))
    expect(await ties()).toEqual([{ type: 'ALLY' }])
    expect(news(again.changes)).toEqual([praise])
  })

  it('an ally believed to be failing is lent nothing, and it is said once', async () => {
    const { a, b, leaderA } = await makePair('DEFEND')
    await prisma.faction.update({ where: { id: a.id }, data: { resources: 90 } })
    await prisma.faction.update({ where: { id: b.id }, data: { resources: 5 } })
    const [factionAId, factionBId] = ordered(a.id, b.id)
    await prisma.factionTie.create({ data: { campaignId, factionAId, factionBId, type: 'ALLY', since: 1 } })
    const rumor = await hears(leaderA, b, 'WEAK', 4)

    const { changes } = await tickEconomy(ctx(5))
    expect(changes.map((c) => [c.field, c.entityName])).toEqual([['aidRefused', 'Iron Court']])
    expect(news(changes)).toEqual([rumor])
    await persistWorldEvents(campaignId, simTurn(5), changes)
    expect((await tickEconomy(ctx(6))).changes).toEqual([])
    expect(await prisma.factionDebt.count({ where: { campaignId } })).toBe(0)

    // The talk dies down, and the loan is made.
    await tickEconomy(ctx(20))
    expect(await prisma.factionDebt.count({ where: { campaignId } })).toBe(1)
  })

  it('schemes against whichever rival it has heard is weakest', async () => {
    const { a, b, leaderA } = await makePair('DEFEND')
    const elm = await prisma.faction.create({ data: { campaignId, name: 'Elm', goal: 'DEFEND', military: 50, stability: 90 } })
    for (const [other, since] of [[b.id, 1], [elm.id, 2]] as const) {
      const [factionAId, factionBId] = ordered(a.id, other)
      await prisma.factionTie.create({ data: { campaignId, factionAId, factionBId, type: 'RIVAL', since } })
    }
    await prisma.faction.update({ where: { id: a.id }, data: { military: 50, resources: 90 } })
    const rumor = await hears(leaderA, elm, 'WEAK', 4)
    const goals = (await tickFactions(ctx(5))).changes.filter((c) => c.field === 'goal' && c.entityId === a.id)
    expect(goals.map((c) => c.newValue)).toEqual(['DESTABILIZE_RIVAL'])
    expect(news(goals)).toEqual([rumor])

    const { changes, pendingAmbitions } = await tickFactionAmbitions(ctx(5))
    expect(pendingAmbitions?.find((p) => p.factionId === a.id)?.targetFactionName).toBe('Elm')
    expect(news(changes)).toEqual([rumor])
  })
})
