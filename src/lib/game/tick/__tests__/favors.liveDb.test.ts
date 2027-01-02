// Favors a player owes being called in, answered and ignored, against real
// Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run favors.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { NotificationService } from '@/lib/notifications/notification-service'
import { tellOfFavors } from '@/lib/notifications/favor-notices'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { applyWorldUpdates } from '../../stateUpdater'
import { sceneTurn, simTurn } from '../../turnClock'
import { tickFavors } from '../favorTick'
import { persistWorldEvents } from '../worldEventLog'
import type { WorldChange } from '../types'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('favors come due (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')
  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `favor-${Date.now()}@test.invalid`, password: 'x' } })).id })
  beforeEach(() => { told.mockReset(); told.mockResolvedValue({} as any) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Favor Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10, currentTurnNumber: 5 } })
    const hero = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {} } })
    const faction = (name: string, data: object = {}) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, resources: 60, ...data } })
    const npc = (name: string, data: object = {}) => prisma.nPC.create({ data: { campaignId, name, ...data } })
    const war = (attackerFactionId: string, defenderFactionId: string) => prisma.war.create({
      data: {
        campaignId, name: 'War', attackerFactionId, defenderFactionId, startedTurn: 9,
        participants: { create: [{ factionId: attackerFactionId, side: 'ATTACKER', joinedTurn: 9 }, { factionId: defenderFactionId, side: 'DEFENDER', joinedTurn: 9 }] },
      },
    })
    const owe = (to: { id: string; name: string }, counterpartyType: 'npc' | 'faction', data: object = {}) => prisma.debt.create({
      data: { campaignId, characterId: hero.id, direction: 'OWED_BY_CHARACTER', counterpartyType, counterpartyId: to.id, counterpartyName: to.name, description: 'Hid them from the watch', turnCreated: 1, ...data },
    })
    const tick = async (turn: number) => {
      const { changes } = await tickFavors({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma } as any)
      await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    return {
      campaignId, hero, faction, npc, war, owe, tick,
      /** Whoever is owed asks sooner or later, not on a set day. */
      untilCalled: async (from: number): Promise<{ changes: WorldChange[]; turn: number }> => {
        for (let turn = from; turn < from + 80; turn++) { const changes = await tick(turn); if (changes.length > 0) return { changes, turn } }
        return { changes: [], turn: from + 80 }
      },
      scene: (n: number) => prisma.worldMeta.update({ where: { campaignId }, data: { currentTurnNumber: n } }),
      say: (debt_changes: object[], n = 6) => applyWorldUpdates(
        campaignId, { scene_text: '', world_updates: { pc_changes: [{ character_name_or_id: 'Arden', changes: { debt_changes } }] } } as any, sceneTurn(n), true, undefined, [], [hero.id]
      ),
      debts: () => prisma.debt.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } }),
      now: () => prisma.character.findUniqueOrThrow({ where: { id: hero.id }, include: { factionStandings: true } }),
    }
  }

  it('is kept until there is a reason, then asked for once, and the player hears', async () => {
    const w = await world()
    const [ash, thorn] = [await w.faction('Ash'), await w.faction('Thorn')]
    const mira = await w.npc('Mira', { factionId: ash.id })
    await w.owe(mira, 'npc')
    await w.owe(ash, 'faction')
    expect((await w.untilCalled(10)).changes).toEqual([])

    await w.war(thorn.id, ash.id)
    const { changes, turn } = await w.untilCalled(10)
    expect(changes).toMatchObject([{ field: 'favorCalled', newValue: 'stand with Ash in its war against Thorn', relatedIds: [w.hero.id] }])
    // One thing at a time, however long nobody plays.
    expect(await w.tick(turn + 1)).toEqual([])
    expect(await w.tick(turn + 40)).toEqual([])
    await tellOfFavors(w.campaignId, changes)
    await tellOfFavors(w.campaignId, [])
    expect(told.mock.calls.map(([n]) => [n.title, n.userId])).toEqual([[`${changes[0].entityName} wants a favor repaid`, userId]])
    const { worldSummary } = await buildWorldSummaryForAI(w.campaignId)
    expect(worldSummary.characters.find((c) => c.name === 'Arden')!.debts!.owedByCharacter.map((d) => d.asks).filter(Boolean)).toEqual(['stand with Ash in its war against Thorn'])
  })

  it('costs them when nobody answers, but only once the table has played on', async () => {
    const w = await world()
    const ash = await w.faction('Ash', { resources: 5 })
    const lord = await w.npc('Lord Ash', { factionId: ash.id, factionRole: 'LEADER' })
    await w.owe(ash, 'faction')
    const { turn } = await w.untilCalled(10)
    await w.scene(9)
    const changes = await w.tick(turn + 5)
    expect(changes).toMatchObject([{ field: 'favorRefused', newValue: 'Ash' }])
    expect(await w.debts()).toMatchObject([{ status: 'RESOLVED', outcome: 'IGNORED' }])
    const hero = await w.now()
    expect(hero.factionStandings).toMatchObject([{ factionId: ash.id, value: -1 }])
    expect((hero.relationships as any)[lord.id].trust).toBeLessThan(0)
    await tellOfFavors(w.campaignId, changes)
    expect(told.mock.calls.at(-1)![0]).toMatchObject({ title: 'Ash has stopped waiting' })
    // What came of it leads back to the asking.
    const refused = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'character.favorRefused' } })
    const asked = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'faction.favorCalled' } })
    expect(await prisma.worldEventCause.count({ where: { eventId: refused.id, causeId: asked.id } })).toBe(1)
  })

  it('is asked for, put off and repaid in scenes', async () => {
    const w = await world()
    const ash = await w.faction('Ash')
    const lord = await w.npc('Lord Ash', { factionId: ash.id, factionRole: 'LEADER' })
    await w.owe(ash, 'faction')
    const debt = { counterparty_name: 'Ash', counterparty_type: 'faction', direction: 'owed_by_character', reason: '' }
    await w.say([{ ...debt, action: 'call', description: 'burn the bridge' }])
    await w.say([{ ...debt, action: 'call', description: 'burn the bridge by spring' }], 8)
    expect(await w.debts()).toMatchObject([{ asks: 'burn the bridge by spring', calledAtScene: 8, status: 'OUTSTANDING' }])
    await tellOfFavors(w.campaignId, [])
    expect(told).not.toHaveBeenCalled()

    await w.say([{ ...debt, action: 'resolve', outcome: 'honored', description: 'The bridge is ash' }], 9)
    expect(await w.debts()).toMatchObject([{ status: 'RESOLVED', outcome: 'HONORED' }])
    const hero = await w.now()
    expect(hero.factionStandings).toMatchObject([{ value: 1 }])
    expect((hero.relationships as any)[lord.id].trust).toBeGreaterThan(0)
  })

  it.each([['somebody new to them', 0], ['somebody they know', 5]])('does not hold one refusal against them twice: %s', async (_who, trust) => {
    const w = await world()
    const mira = await w.npc('Mira')
    if (trust) await prisma.character.update({ where: { id: w.hero.id }, data: { relationships: { [mira.id]: { trust, tension: 0, respect: 0, fear: 0 } } } })
    await w.owe(mira, 'npc', { asks: 'help', calledTurn: 9, calledAtScene: 5 })
    await applyWorldUpdates(w.campaignId, { scene_text: '', world_updates: { pc_changes: [{ character_name_or_id: 'Arden', changes: {
      relationship_changes: [{ entity_id: mira.id, entity_name: 'Mira', trust_delta: -15, reason: 'Said no' }],
      debt_changes: [{ counterparty_name: 'Mira', counterparty_type: 'npc', direction: 'owed_by_character', reason: '', action: 'resolve', outcome: 'refused', description: 'Said no' }],
    } }] } } as any, sceneTurn(6), true, undefined, [], [w.hero.id])
    expect(((await w.now()).relationships as any)[mira.id].trust).toBe(trust - 15)
    expect(await w.debts()).toMatchObject([{ outcome: 'REFUSED' }])
  })

  it('moves nobody when it was never called in, and dies with whoever was owed', async () => {
    const w = await world()
    const [mira, joss] = [await w.npc('Mira'), await w.npc('Joss', { isAlive: false })]
    await w.owe(mira, 'npc')
    await w.owe(joss, 'npc')
    await w.say([{ counterparty_name: 'Mira', counterparty_type: 'npc', direction: 'owed_by_character', reason: '', action: 'resolve', outcome: 'refused', description: 'Told her no' }])
    expect((await w.now()).relationships ?? {}).toEqual({})
    await w.tick(10)
    expect((await w.debts()).map((d) => d.outcome)).toEqual(['REFUSED', 'LAPSED'])
  })

  it('a call to arms nobody served is pressed, and refusing it is refusing them', async () => {
    const w = await world()
    const ash = await w.faction('Ash')
    const law = await prisma.factionLaw.create({ data: { factionId: ash.id, kind: 'CALL_TO_ARMS', turnEnacted: 8 } })
    await w.owe(ash, 'faction', { lawId: law.id })
    expect((await w.untilCalled(10)).changes).toMatchObject([{ newValue: 'report for the service they owe' }])
  })
})
