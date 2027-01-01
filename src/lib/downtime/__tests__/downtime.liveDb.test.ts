// Downtime on the world's clock, against real Postgres. The storyteller is
// stubbed. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run downtime.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '@/lib/ai/chatCompletion'
import { secretsForPlayer } from '@/lib/game/secrets'
import { NotificationService } from '@/lib/notifications/notification-service'
import { AIDrivenDowntimeService, DowntimeError, passDowntime } from '../ai-downtime-service'
import { surroundings } from '../surroundings'

vi.mock('@/lib/ai/chatCompletion', () => ({ callChatCompletion: vi.fn() }))

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('downtime on the world clock (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const model = vi.mocked(callChatCompletion)
  const told = vi.spyOn(NotificationService, 'createNotification')
  const outcome = (over: object = {}) => ({ primaryOutcome: 'You found something out.', narrative: 'You found something out.', ...over })
  /** Answer each kind of question by what the prompt asks for. */
  const answers = (by: { start?: object; day?: object; answer?: object; done?: object }) => model.mockImplementation(async ({ userPrompt: p }) => {
    const said = p.includes('"isViable"') ? { summary: 'Watching the mayor.', estimatedDuration: 3, costs: {}, riskLevel: 'low', isViable: true, ...by.start }
      : p.includes('secretsUncovered') ? by.done ?? outcome()
        : p.includes('The player answers') ? by.answer ?? { text: 'It works.' }
          : by.day ?? { text: 'A quiet day.', needs_answer: false }
    return { ok: true, content: JSON.stringify(said), usage: {} }
  })
  const asked = (needle: string) => model.mock.calls.map(([r]) => r.userPrompt).filter((p) => p.includes(needle))

  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `downtime-${Date.now()}@test.invalid`, password: 'x' } })).id })
  beforeEach(() => { model.mockReset(); told.mockReset(); told.mockResolvedValue({} as any); answers({}) })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Downtime Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10, currentTurnNumber: 5, totalElapsedGameHours: 1000 } })
    const ford = await prisma.location.create({ data: { campaignId, name: 'Fordwick', isDiscovered: true, population: 500 } })
    const hero = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {}, locationId: ford.id } })
    const mayor = await prisma.nPC.create({ data: { campaignId, name: 'Mayor Pell', isDiscovered: true, locationId: ford.id, importance: 3 } })
    return {
      campaignId, ford, hero, mayor,
      hours: async (n: number) => { await prisma.worldMeta.update({ where: { campaignId }, data: { totalElapsedGameHours: { increment: n } } }); await passDowntime(campaignId) },
      now: () => prisma.downtimeActivity.findFirstOrThrow({ where: { characterId: hero.id }, orderBy: { createdAt: 'desc' }, include: { events: { orderBy: { dayNumber: 'asc' } } } }),
    }
  }

  it('moves only when the world does, and is done when its days are', async () => {
    const w = await world()
    await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I watch the mayor')
    await w.hours(0); await w.hours(23)
    expect(await w.now()).toMatchObject({ status: 'ACTIVE', currentDay: 0, events: [] })
    await w.hours(1)
    expect(await w.now()).toMatchObject({ currentDay: 1, events: [{ dayNumber: 1, eventText: 'A quiet day.' }] })
    await w.hours(0) // the same day again tells nothing new
    expect((await w.now()).events).toHaveLength(1)
    await w.hours(24 * 10)
    expect(await w.now()).toMatchObject({ status: 'COMPLETED', finalOutcome: 'You found something out.' })
    expect(told.mock.calls.map(([n]) => n.title)).toEqual(['Arden has finished'])
  })

  it('carries over what was already under way', async () => {
    const w = await world()
    await prisma.downtimeActivity.create({ data: { characterId: w.hero.id, description: 'x', summary: 'Old work.', estimatedDays: 40, currentDay: 5 } })
    await w.hours(0)
    expect(await w.now()).toMatchObject({ currentDay: 5, startedAtHours: 1000 - 5 * 24 })
    await w.hours(48)
    expect(await w.now()).toMatchObject({ currentDay: 7, status: 'ACTIVE' })
  })

  it('is shaped by what is going on where they are', async () => {
    const w = await world()
    expect((await surroundings(w.hero)).strain).toBe(0)
    const ash = await prisma.faction.create({ data: { campaignId: w.campaignId, name: 'House Ash', isDiscovered: true, laws: { create: { kind: 'CURFEW', turnEnacted: 1 } } as any } }).catch(() =>
      prisma.faction.create({ data: { campaignId: w.campaignId, name: 'House Ash', isDiscovered: true } }))
    await prisma.location.update({ where: { id: w.ford.id }, data: { conditionScore: 20, isContested: true, ownerFactionId: ash.id } })
    const event = (reason: string, over: object = {}) => prisma.worldEvent.create({ data: {
      campaignId: w.campaignId, turnNumber: 9, type: 'faction.battle', targetType: 'FACTION', targetId: ash.id, targetName: 'House Ash', field: 'battle', newValue: 'won',
      reason, significant: true, importance: 'MAJOR', origin: 'worldTick', originLocationId: w.ford.id, ...over,
    } as any })
    await prisma.faction.create({ data: { campaignId: w.campaignId, name: 'The Pale Hand', isDiscovered: false } })
    await event('House Ash beat House Thorn at Fordwick')
    await event('House Ash fell out with The Pale Hand', { type: 'faction.goal', field: 'goal' })
    const here = await surroundings(w.hero)
    expect(here.strain).toBe(1)
    const said = here.lines.join('\n')
    for (const part of ['Fordwick', 'in ruins', 'Held by House Ash, and being fought over', 'House Ash beat House Thorn at Fordwick', 'Mayor Pell']) expect(said).toContain(part)
    expect(said).not.toContain('Pale Hand')

    await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I watch the mayor')
    await w.hours(24)
    for (const prompt of [asked('"isViable"')[0], asked('needs_answer')[0]]) expect(prompt).toContain('House Ash beat House Thorn at Fordwick')
  })

  it('asks the player when it needs to, and what they said counts', async () => {
    const w = await world()
    answers({ start: { estimatedDuration: 5 }, day: { text: 'The mayor turns. "Who are you?"', needs_answer: true }, answer: { text: 'He laughs and waves you off.' } })
    await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I watch the mayor')
    await w.hours(24)
    expect(told.mock.calls.map(([n]) => [n.title, n.message])).toEqual([['Arden has something to answer', 'The mayor turns. "Who are you?"']])
    const [event] = (await w.now()).events
    await AIDrivenDowntimeService.respondToDynamicEvent(event.id, 'I say I am lost')
    await expect(AIDrivenDowntimeService.respondToDynamicEvent(event.id, 'I run')).rejects.toThrow(DowntimeError)
    await w.hours(24 * 20)
    expect(asked('secretsUncovered')[0]).toContain('They answered: "I say I am lost" He laughs and waves you off.')
  })

  it('refuses what cannot be done, in words, and lets go of one thing for another', async () => {
    const w = await world()
    answers({ start: { isViable: false, aiNotes: 'Nobody here can teach that.' } })
    await expect(AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I learn magic')).rejects.toThrow('Nobody here can teach that.')
    answers({})
    const { id } = await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I watch the mayor')
    await expect(AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I sleep')).rejects.toThrow(DowntimeError)
    await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I sleep', undefined, true)
    expect((await prisma.downtimeActivity.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED')
  })

  it('keeps a secret it turned up, matching the one that exists, without its subject knowing', async () => {
    const w = await world()
    const secret = await prisma.secret.create({ data: { campaignId: w.campaignId, npcId: w.mayor.id, content: 'The mayor sold the grain stores to pay gambling debts.', weight: 2, turnCreated: 1, knowers: { create: { npcId: w.mayor.id, turnLearned: 1 } } } })
    const stranger = await prisma.nPC.create({ data: { campaignId: w.campaignId, name: 'Odd Stranger', isDiscovered: false, locationId: w.ford.id } })
    await prisma.secret.create({ data: { campaignId: w.campaignId, npcId: stranger.id, content: 'Nobody should be offered this.', weight: 2, turnCreated: 1 } })
    answers({ done: outcome({ knowledge: { secretsUncovered: [
      { id: secret.id.slice(-6), about: 'Mayor Pell', secret: 'He sold the grain.', certain: true, how: 'The ledger in his desk' },
      { about: 'Mayor Pell', secret: 'He meets a hooded rider by the mill each new moon.', certain: false, how: 'Fresh tracks behind the mill' },
    ] } }) })
    await AIDrivenDowntimeService.createDynamicActivity(w.hero.id, 'I look into the mayor')
    await w.hours(24 * 10)
    const offered = asked('secretsUncovered')[0]
    expect(offered).toContain('sold the grain stores')
    expect(offered).not.toContain('Nobody should be offered this')
    const sheet = await secretsForPlayer(w.hero.id)
    expect(sheet.known).toMatchObject([{ id: secret.id, about: 'Mayor Pell', how: 'The ledger in his desk' }])
    expect(sheet.suspected).toMatchObject([{ about: 'Mayor Pell', clue: 'Fresh tracks behind the mill' }])
    expect(await prisma.secret.count({ where: { npcId: w.mayor.id } })).toBe(2)
    const knows = await prisma.secretKnower.findMany({ where: { characterId: w.hero.id } })
    expect(knows.map((k) => k.subjectAware)).toEqual([false, false])
  })
})
