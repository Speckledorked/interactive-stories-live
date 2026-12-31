// A secret held over somebody, from the threat to what came of it, against
// real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run leverage.liveDb

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellOfLeverage } from '@/lib/notifications/leverage-notices'
import { applyWorldUpdates } from '../../stateUpdater'
import { holdsForPlayer } from '../../leverage'
import { secretsForScene } from '../../secrets'
import { canonicalPair } from '../../tieGraph'
import { sceneTurn, simTurn } from '../../turnClock'
import { persistWorldEvents } from '../worldEventLog'
import { COMES_BACK, tickLeverage } from '../leverageTick'
import { tickSecrets } from '../secretTick'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('holding a secret over somebody (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `leverage-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  beforeEach(() => { told.mockReset().mockResolvedValue({} as any) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Leverage Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId } })
    const nature = (ambition: number, selfPreservation = 50, loyalty = 50) => ({ disposition: { ambition, selfPreservation, loyalty } })
    const npc = (name: string, data: object = {}) => prisma.nPC.create({ data: { campaignId, name, isDiscovered: true, ...nature(50), ...data } })
    const faction = (name: string, data: object = {}) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, resources: 50, stability: 50, ...data } })
    const character = (name: string, data: object = {}) => prisma.character.create({ data: { campaignId, userId, name, stats: {}, ...data } })
    const secret = (about: object, knownTo: Array<{ npcId: string } | { characterId: string }>, weight = 2, content = 'Sold the gate codes to the raiders') =>
      prisma.secret.create({ data: { campaignId, content, weight, ...about, knowers: { create: knownTo } } })
    const tick = async (turn: number, handler = tickLeverage) => {
      const { changes } = await handler({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma } as any)
      await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    const holds = () => prisma.leverage.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } })
    /** Run turns until somebody makes a move, and say when. */
    const untilAsked = async (from = 1, most = 400) => {
      const before = (await holds()).length
      for (let turn = from; turn < from + most; turn++) {
        await tick(turn)
        if ((await holds()).length > before) return turn
      }
      return null
    }
    const report = (updates: object, present: string[] = []) =>
      applyWorldUpdates(campaignId, { scene_text: '', world_updates: updates } as any, sceneTurn(1), true, undefined, [], present)
    const scenes = (currentTurnNumber: number) => prisma.worldMeta.update({ where: { campaignId }, data: { currentTurnNumber } })
    const cause = async (type: string) => (await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type }, include: { causes: { include: { cause: true } } } })).causes.map((c) => c.cause.type)
    return { campaignId, nature, npc, faction, character, secret, tick, holds, untilAsked, report, scenes, cause }
  }

  it('a leader pays for silence, is asked again, and ends up refusing', async () => {
    const w = await world()
    const f = await w.faction('House Vale')
    const lord = await w.npc('Lord', { factionId: f.id, factionRole: 'LEADER' })
    const rusk = await w.npc('Rusk', w.nature(80))
    await w.secret({ npcId: lord.id }, [{ npcId: lord.id }, { npcId: rusk.id }])

    const asked = (await w.untilAsked())!
    expect(await w.holds()).toMatchObject([{ holderNpcId: rusk.id, targetNpcId: lord.id, want: 'COIN', status: 'PRESSED' }])
    // While there is something in it for them, they do not let it slip.
    await w.tick(asked + 1)
    expect((await w.holds())[0].status).toBe('GAVE_IN')
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: f.id } })).resources).toBe(40)
    const pair = canonicalPair(rusk.id, lord.id)!
    expect(await prisma.npcTie.findFirst({ where: { npcAId: pair.aId, npcBId: pair.bId } })).toMatchObject({ type: 'RIVAL' })
    for (let turn = asked + 2; turn < asked + 15; turn++) expect(await w.tick(turn, tickSecrets)).toEqual([])

    const again = (await w.untilAsked(asked + 2))!
    expect(again).toBeGreaterThan(asked + COMES_BACK)
    await w.tick(again + 1)
    const third = (await w.untilAsked(again + 2))!
    await w.tick(third + 1)
    expect((await w.holds()).map((l) => l.status)).toEqual(['GAVE_IN', 'GAVE_IN', 'DEFIED'])
    const out = await w.tick(third + 2)
    expect(out.map((c) => c.field)).toContain('secretExposed')
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: f.id } })).stability).toBeLessThan(50)
    expect(await w.cause('npc.secretExposed')).toEqual(['npc.leverageUsed'])
    // Out is out. There is nothing left to sell.
    expect(await w.untilAsked(third + 3, 60)).toBeNull()
  }, 60_000)

  it('takes the seat, ends a feud, or gets one secret for another', async () => {
    const office = await world()
    const f = await office.faction('House Vale')
    const lord = await office.npc('Lord', { factionId: f.id, factionRole: 'LEADER' })
    const heir = await office.npc('Heir', { factionId: f.id, factionRole: 'MEMBER', ...office.nature(90, 50, 20) })
    await office.secret({ npcId: lord.id }, [{ npcId: heir.id }], 3)
    await office.tick((await office.untilAsked())! + 1)
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: heir.id } })).factionRole).toBe('LEADER')
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: lord.id } })).factionRole).toBe('MEMBER')
    expect(await office.cause('npc.factionRole')).toEqual(['npc.leverageUsed'])

    const truce = await world()
    const [vale, ash] = [await truce.faction('House Vale'), await truce.faction('Ash')]
    const [a, b] = [await truce.npc('Lord', { factionId: vale.id, factionRole: 'LEADER' }), await truce.npc('Cinder', { factionId: ash.id, factionRole: 'LEADER' })]
    const pair = canonicalPair(vale.id, ash.id)!
    await prisma.factionTie.create({ data: { campaignId: truce.campaignId, factionAId: pair.aId, factionBId: pair.bId, type: 'RIVAL' } })
    await truce.secret({ npcId: a.id }, [{ npcId: b.id }])
    const at = (await truce.untilAsked())!
    // They were at war by the time the answer came.
    await prisma.war.create({
      data: {
        campaignId: truce.campaignId, name: 'War', startedTurn: at, attackerFactionId: vale.id, defenderFactionId: ash.id,
        participants: { create: [{ factionId: vale.id, side: 'ATTACKER', joinedTurn: at }, { factionId: ash.id, side: 'DEFENDER', joinedTurn: at }] },
      },
    })
    expect((await truce.tick(at + 1)).map((c) => c.field)).toEqual(['leverageUsed', 'peaceMade', 'pactMade'])
    expect(await prisma.war.count({ where: { campaignId: truce.campaignId, status: 'ESCALATING' } })).toBe(0)

    const swap = await world()
    const [mira, rusk] = [await swap.npc('Mira'), await swap.npc('Rusk', swap.nature(80))]
    const other = await swap.npc('Oren')
    await swap.secret({ npcId: mira.id }, [{ npcId: rusk.id }])
    const worth = await swap.secret({ npcId: other.id }, [{ npcId: mira.id }], 1, 'Forged the will')
    await swap.tick((await swap.untilAsked())! + 1)
    expect(await prisma.secretKnower.count({ where: { secretId: worth.id, npcId: rusk.id, suspects: false } })).toBe(1)
  }, 60_000)

  it('friends, and people with nothing to gain, just keep it', async () => {
    const w = await world()
    const f = await w.faction('House Vale')
    const lord = await w.npc('Lord', { factionId: f.id, factionRole: 'LEADER' })
    const [friend, idle] = [await w.npc('Friend', w.nature(90)), await w.npc('Idle', w.nature(20))]
    const pair = canonicalPair(friend.id, lord.id)!
    await prisma.npcTie.create({ data: { campaignId: w.campaignId, npcAId: pair.aId, npcBId: pair.bId, type: 'ALLY' } })
    await w.secret({ npcId: lord.id }, [{ npcId: friend.id }, { npcId: idle.id }])
    const pc = await w.character('Kess', { relationships: { [friend.id]: { trust: 40, tension: 0, respect: 0, fear: 0 } } })
    await w.secret({ characterId: pc.id }, [{ characterId: pc.id }, { npcId: friend.id }])
    expect(await w.untilAsked(1, 200)).toBeNull()
  }, 60_000)

  it('a player is told, has time, and is held to their silence', async () => {
    const w = await world()
    const rusk = await w.npc('Rusk', w.nature(80))
    const kess = await w.character('Kess', { resources: { gold: 100 } })
    const other = await w.character('Bryn')
    const secret = await w.secret({ characterId: kess.id }, [{ characterId: kess.id }, { npcId: rusk.id }])
    await w.scenes(4)
    const asked = (await w.untilAsked())!
    expect(await w.holds()).toMatchObject([{ targetCharacterId: kess.id, want: 'COIN', amount: 50, sceneRaised: 4 }])

    await tellOfLeverage(w.campaignId)
    await tellOfLeverage(w.campaignId)
    expect(told).toHaveBeenCalledTimes(1)
    expect(told.mock.calls[0][0]).toMatchObject({ userId, title: 'Rusk knows your secret' })
    expect(JSON.stringify(told.mock.calls)).not.toContain('gate codes')
    expect(await holdsForPlayer(kess.id)).toMatchObject([{ side: 'against', text: 'Rusk knows, and wants 50 gold to keep quiet. Give your answer in a scene.' }])
    expect(await holdsForPlayer(other.id)).toEqual([])
    expect((await secretsForScene(w.campaignId, { npcIds: [], characterIds: [kess.id] })).join()).toContain('Rusk is holding this over Kess and wants 50 gold. No answer yet.')

    // However long it takes them to play.
    for (let turn = asked + 1; turn < asked + 30; turn++) expect(await w.tick(turn)).toEqual([])
    expect((await prisma.character.findUniqueOrThrow({ where: { id: kess.id } })).resources).toEqual({ gold: 100 })
    await w.scenes(7)
    expect((await w.tick(asked + 30)).map((c) => c.field)).toEqual(['leverageUsed', 'secretExposed'])
    expect((await prisma.secret.findUniqueOrThrow({ where: { id: secret.id } })).exposedTurn).toBe(asked + 30)
  }, 60_000)

  it('scenes: a player answers one, and uses one of their own', async () => {
    const w = await world()
    const f = await w.faction('House Vale')
    const lord = await w.npc('Lord', { factionId: f.id, factionRole: 'LEADER' })
    const [rusk, kess] = [await w.npc('Rusk'), await w.character('Kess', { resources: { gold: 10 } })]
    const mine = await w.secret({ characterId: kess.id }, [{ characterId: kess.id }, { npcId: rusk.id }], 2, 'Deserted from the northern army')
    const his = await w.secret({ npcId: lord.id }, [{ characterId: kess.id }], 3)
    const press = (over: object) => w.report({ leverage_changes: [{ action: 'press', ...over }] }, [kess.id])

    await press({ id: mine.id, who: ['Rusk'], want: 'favor', terms: 'a letter carried north' })
    await w.report({ leverage_changes: [{ action: 'yield', id: mine.id, who: ['Rusk'] }] }, [kess.id])
    expect(await holdsForPlayer(kess.id)).toMatchObject([{ secretId: mine.id, text: 'Rusk knows. You gave them what they wanted, and they have kept quiet.' }])

    // Nobody can use what they do not know, or hold a thing over themselves.
    await press({ id: his.id, who: ['Rusk'], want: 'coin' })
    await press({ id: his.id, who: ['Kess'], over: 'Kess', want: 'coin' })
    expect(await prisma.leverage.count({ where: { secretId: his.id } })).toBe(0)

    // Asked by letter, answered while nobody plays.
    await press({ id: his.id, who: ['Kess'], want: 'coin', amount: 9999, terms: 'more than he can spare' })
    await w.tick(1)
    const after = await prisma.character.findUniqueOrThrow({ where: { id: kess.id } })
    expect(after.resources).toEqual({ gold: 310 })
    expect((after.relationships as any)[lord.id]).toMatchObject({ trust: -25, tension: 20, fear: 15 })
    const felt = after.relationships
    await tellOfLeverage(w.campaignId)
    expect(told.mock.calls.map(([n]) => n.title)).toEqual(['Lord has given in'])

    // Asked and answered to their face. What changed hands is the scene's to report.
    await press({ id: his.id, who: ['Kess'], want: 'law', law: 'LIGHT_DUES' })
    await w.report({ leverage_changes: [{ action: 'yield', id: his.id }] }, [kess.id])
    expect(await prisma.factionLaw.findMany({ where: { factionId: f.id } })).toMatchObject([{ kind: 'LIGHT_DUES' }])

    await press({ id: his.id, who: ['Kess'], want: 'coin', amount: 50 })
    await w.report({ leverage_changes: [{ action: 'refuse', id: his.id, who: ['Lord'] }] }, [kess.id])
    // To their face, what they made of it is the scene's to report.
    expect((await prisma.character.findUniqueOrThrow({ where: { id: kess.id } })).relationships).toEqual(felt)
    for (let turn = 2; turn < 10; turn++) await w.tick(turn)
    expect((await holdsForPlayer(kess.id)).find((h) => h.side === 'mine')?.text).toBe('You asked for 50 gold. Lord refused. What you do about it is up to you.')
    expect((await prisma.secret.findUniqueOrThrow({ where: { id: his.id } })).exposedTurn).toBeNull()
  }, 60_000)
})
