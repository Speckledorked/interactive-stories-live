// A lie from the telling of it to what it costs, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run lies.liveDb

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { applyWorldUpdates } from '../../stateUpdater'
import { liesCaughtBy, liesForScene } from '../../lies'
import { secretRef } from '../../secrets'
import { sceneTurn, simTurn } from '../../turnClock'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { persistWorldEvents } from '../worldEventLog'
import { tickFactionRelationships } from '../relationshipTick'
import { tickLies } from '../lieTick'
import type { RegardMap } from '../../regard'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('lies (real database)', () => {
  const campaigns: string[] = []
  let userId: string

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `lies-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Lie Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId } })
    const ctx = (turn: number, dryRun = false) => ({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma }) as any
    const tick = async (turn: number, dryRun = false) => {
      const { changes } = await tickLies(ctx(turn, dryRun))
      if (!dryRun) await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    const until = async (field: string, from = 1, most = 400) => {
      for (let turn = from; turn < from + most; turn++) if ((await tick(turn)).some((c) => c.field === field)) return turn
      throw new Error(`no ${field} in ${most} turns`)
    }
    return {
      campaignId, ctx, tick, until,
      npc: (name: string, data: object = {}) => prisma.nPC.create({ data: { campaignId, name, isDiscovered: true, ...data } }),
      character: (name: string, data: object = {}) => prisma.character.create({ data: { campaignId, userId, name, stats: {}, ...data } }),
      faction: (name: string, stability: number) => prisma.faction.create({ data: { campaignId, name, stability, isDiscovered: true } }),
      rivals: (a: string, b: string) => {
        const [factionAId, factionBId] = [a, b].sort()
        return prisma.factionTie.create({ data: { campaignId, factionAId, factionBId, type: 'RIVAL' } })
      },
      hears: (worldEventId: string, turnNumber: number, who: { npcId?: string; characterId?: string }) =>
        prisma.eventWitness.create({ data: { campaignId, worldEventId, grade: 'TOLD', turnNumber, ...who } }),
      report: (lie_changes: object[], present: string[] = [], sceneOrigin = true) =>
        applyWorldUpdates(campaignId, { scene_text: '', world_updates: { lie_changes } } as any, sceneTurn(1), sceneOrigin, undefined, [], present),
      event: (type: string) => prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type }, include: { causes: true } }),
      lie: () => prisma.lie.findFirstOrThrow({ where: { campaignId }, include: { hearers: true } }),
    }
  }
  const feelings = async (id: string) => (await prisma.character.findUniqueOrThrow({ where: { id } })).relationships as unknown as RegardMap

  it('a leader talks a rival down, fools another leader, and pays for it when somebody knows better', async () => {
    const w = await world()
    const [vale, reach, coast] = [await w.faction('House Vale', 70), await w.faction('The Reach', 60), await w.faction('The Coast', 60)]
    const liar = await w.npc('Lord Reach', { factionId: reach.id, factionRole: 'LEADER' })
    const fooled = await w.npc('Coast Lord', { factionId: coast.id, factionRole: 'LEADER' })
    // Enough of them that somebody is sure to speak up in the turns there are.
    const household = await Promise.all(['Steward', 'Cook', 'Groom', 'Clerk'].map((who) => w.npc(`Vale ${who}`, { factionId: vale.id })))
    await w.rivals(vale.id, reach.id)

    // Vale has no leader to lie back.
    for (let turn = 1; turn < 100; turn++) await w.tick(turn, true)
    expect(await prisma.lie.count({ where: { campaignId: w.campaignId } })).toBe(0)
    const told = await w.until('rumor')
    const rumor = await w.event('faction.rumor')
    expect(rumor).toMatchObject({ targetId: vale.id, newValue: 'WEAK' })
    // What travels never says who is behind it, or that it is false.
    expect(JSON.stringify(rumor)).not.toContain('Lord Reach')
    expect(rumor.causes).toEqual([])
    expect(await w.lie()).toMatchObject({ liarId: liar.id, kind: 'FACTION_WEAK', turnTold: told })

    await w.hears(rumor.id, told + 1, { npcId: fooled.id })
    await w.tick(told + 1)
    expect((await w.lie()).eventId).toBe(rumor.id)
    expect((await w.lie()).hearers).toMatchObject([{ npcId: fooled.id, seenThrough: false }])
    for (let turn = told + 2; turn < told + 40; turn++) expect(await w.tick(turn)).toEqual([])

    for (const { id } of household) await w.hears(rumor.id, told + 40, { npcId: id })
    const caught = await w.until('caughtLying', told + 40, 20)
    const event = await w.event('npc.caughtLying')
    expect(event.causes.map((c) => c.causeId)).toEqual([rumor.id])
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: reach.id } })).influence).toBe(44)

    // Nothing else would make these two anything to each other.
    await prisma.faction.update({ where: { id: reach.id }, data: { goal: 'EXPAND' } })
    await tickFactionRelationships(w.ctx(caught + 1))
    const [factionAId, factionBId] = [coast.id, reach.id].sort()
    expect(await prisma.factionTie.findUnique({ where: { factionAId_factionBId: { factionAId, factionBId } } })).toMatchObject({ type: 'RIVAL' })
  })

  it("blackens a character's name, and gives it back when it comes out", async () => {
    const w = await world()
    const [enemy, stranger, friend] = [await w.npc('Greer'), await w.npc('Oda'), await w.npc('Tam')]
    const kess = await w.character('Kess', { relationships: {
      [enemy.id]: { trust: -60, tension: 40, respect: 0, fear: 0 }, [friend.id]: { trust: 40, tension: 0, respect: 10, fear: 0 },
    } })
    const told = await w.until('slander')
    const rumor = await w.event('character.slander')
    expect(JSON.stringify(rumor)).not.toContain('Greer')
    await w.hears(rumor.id, told + 1, { npcId: stranger.id })
    await w.tick(told + 1)
    expect((await feelings(kess.id))[stranger.id]).toMatchObject({ trust: -8, tension: 5 })
    await w.tick(told + 2)
    expect((await feelings(kess.id))[stranger.id].trust).toBe(-8)

    await w.hears(rumor.id, told + 3, { npcId: friend.id })
    const caught = await w.until('caughtLying', told + 3, 60)
    expect((await feelings(kess.id))[friend.id].trust).toBe(40)
    expect(await liesCaughtBy(kess.id)).toEqual([])
    const event = await w.event('npc.caughtLying')
    await w.hears(event.id, caught + 1, { npcId: stranger.id })
    await w.hears(event.id, caught + 1, { characterId: kess.id })
    await w.tick(caught + 1)
    await w.tick(caught + 2)
    expect((await feelings(kess.id))[stranger.id]).toMatchObject({ trust: 6, tension: 0 })
    expect(await liesCaughtBy(kess.id)).toMatchObject([{ liar: 'Greer' }])
  })

  it('explains a clue away, and falls with the secret it covers', async () => {
    const w = await world()
    const rusk = await w.npc('Rusk')
    const kess = await w.character('Kess')
    const secret = await prisma.secret.create({ data: {
      campaignId: w.campaignId, npcId: rusk.id, content: 'Sold the gate codes',
      knowers: { create: [{ npcId: rusk.id }, { characterId: kess.id, suspects: true, how: 'Raider coin in his desk.' }] },
    } })
    for (let turn = 1; turn < 100; turn++) await w.tick(turn)
    const lie = await w.lie()
    expect(lie).toMatchObject({ kind: 'COVER', secretId: secret.id, claim: 'There is an innocent explanation for this: Raider coin in his desk.' })
    expect(lie.hearers).toMatchObject([{ characterId: kess.id, seenThrough: false }])
    // One is enough.
    expect(await prisma.lie.count({ where: { campaignId: w.campaignId } })).toBe(1)
    const here = { npcIds: [rusk.id], characterIds: [kess.id] }
    expect((await liesForScene(w.campaignId, here)).join()).toContain('The truth: Sold the gate codes')
    expect(JSON.stringify((await buildWorldSummaryForAI(w.campaignId)).worldSummary)).not.toContain('innocent explanation')

    await prisma.secret.update({ where: { id: secret.id }, data: { exposedTurn: 100 } })
    expect((await w.tick(100)).map((c) => c.field)).toEqual(['caughtLying'])
  })

  it('is told and caught in scenes, privately or in front of everybody', async () => {
    const w = await world()
    const [rusk, mira] = [await w.npc('Rusk'), await w.npc('Mira')]
    const [kess, dax] = [await w.character('Kess'), await w.character('Dax')]
    const secret = await prisma.secret.create({ data: { campaignId: w.campaignId, npcId: rusk.id, content: 'Opened the gate' } })
    const present = [kess.id, dax.id]
    const tell = { action: 'tell', liar: 'rusk', claim: 'I was in the chapel all night', truth: 'He was at the gate', covers: secretRef(secret.id) }
    await w.report([tell, { ...tell, claim: 'He was in the chapel the whole night' }, { action: 'tell', liar: 'Kess', claim: 'a', truth: 'b' }], present)
    expect(await prisma.lie.count({ where: { campaignId: w.campaignId } })).toBe(1)
    expect(await w.lie()).toMatchObject({ kind: 'COVER', secretId: secret.id })
    expect((await w.lie()).hearers).toHaveLength(2)
    expect(await liesCaughtBy(kess.id)).toEqual([])

    await w.report([{ action: 'catch', claim: 'in the chapel all night', who: ['Kess', 'Mira'], how: 'The chapel was locked.' }], present)
    expect(await liesCaughtBy(kess.id)).toMatchObject([{ liar: 'Rusk', claim: 'I was in the chapel all night', how: 'The chapel was locked.' }])
    expect(await liesCaughtBy(dax.id)).toEqual([])
    expect((await w.lie()).caughtTurn).toBeNull()
    expect((await liesForScene(w.campaignId, { npcIds: [mira.id], characterIds: [dax.id] })).join()).toContain('do not know better: Dax. Have seen through it: Kess (The chapel was locked.); Mira')

    // Nothing the world does on its own may put words in a scene.
    await w.report([{ action: 'catch', claim: 'in the chapel all night', public: true }], [], false)
    expect((await w.lie()).caughtTurn).toBeNull()
    await w.report([{ action: 'catch', claim: 'in the chapel all night', public: true, how: 'Mira swore to it.' }], present)
    expect(await liesCaughtBy(dax.id)).toHaveLength(1)
    expect(await w.event('npc.caughtLying')).toMatchObject({ targetId: rusk.id })
  })
})
