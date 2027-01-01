// A promise from the giving of it to what it costs, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run pledges.liveDb

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { readFileSync } from 'fs'
import { prisma } from '@/lib/prisma'
import { applyWorldUpdates } from '../../stateUpdater'
import { createCharacter } from '../../characterCreation'
import { sceneTurn, simTurn } from '../../turnClock'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { buildUserPrompt } from '@/lib/ai/scenePrompt'
import { persistWorldEvents } from '../worldEventLog'
import { tickPledges } from '../pledgeTick'
import { OVERDUE_GRACE_SCENES } from '../../pledges'
import { reviewPledges } from '../../pledgeReview'
import { loadPledgeEndings, loadPledgeNews } from '../../pledgeNews'
import type { RegardMap } from '../../regard'

const judgePledges = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/pledgeReview', () => ({ judgePledges }))

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('promises (real database)', () => {
  let campaignId: string
  let userId: string

  beforeAll(async () => {
    campaignId = (await prisma.campaign.create({ data: { title: 'Pledge Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })).id
    userId = (await prisma.user.create({ data: { email: `pledge-${campaignId}@test.invalid`, password: 'x' } })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    await prisma.worldMeta.create({ data: { campaignId, totalElapsedGameHours: 100, currentTurnNumber: 1 } })
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  const scene = (turn: number, name: string, changes: object) =>
    applyWorldUpdates(campaignId, { scene_text: '', world_updates: { pc_changes: [{ character_name_or_id: name, changes }] } } as any, sceneTurn(turn), true, undefined, [], [], `scene-${turn}`)
  const clock = (totalElapsedGameHours: number, currentTurnNumber: number) =>
    prisma.worldMeta.update({ where: { campaignId }, data: { totalElapsedGameHours, currentTurnNumber } })
  const tick = async (turn: number, dryRun = false) => {
    const { changes } = await tickPledges({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma } as any)
    if (!dryRun) await persistWorldEvents(campaignId, simTurn(turn), changes)
    return changes.map((c) => c.field)
  }
  const feelings = async (id: string) => (await prisma.character.findUniqueOrThrow({ where: { id } })).relationships as unknown as RegardMap

  it('breaks an overdue promise only after the table has had time to answer for it', async () => {
    const mira = await prisma.nPC.create({ data: { campaignId, name: 'Mira', importance: 1, isDiscovered: true } })
    const kess = await prisma.character.create({ data: { campaignId, userId, name: 'Kess', stats: {} } })
    await scene(1, 'Kess', { promise_changes: [{ action: 'make', to: 'mira', description: 'Bring her brother home', weight: 'sworn', due_in_days: 2 }] })
    expect(await prisma.pledge.findFirstOrThrow({ where: { characterId: kess.id } })).toMatchObject({
      toNpcId: mira.id, weight: 3, dueAtHours: 148, status: 'OPEN', sceneMadeId: 'scene-1', sceneSettledId: null,
    })

    expect(await tick(1)).toEqual([])
    // A month goes by with nobody playing.
    await clock(900, 1)
    for (let turn = 2; turn < 30; turn++) expect(await tick(turn)).toEqual([])
    const { worldSummary } = await buildWorldSummaryForAI(campaignId)
    const prompt = buildUserPrompt({ world_summary: worldSummary, player_actions: [], action_mechanics: [], current_scene_intro: '' } as any)
    expect(prompt).toContain('Promises they have made: "Bring her brother home" (to Mira, sworn, OVERDUE by 31 days)')

    await clock(900, 1 + OVERDUE_GRACE_SCENES)
    expect(await tick(30, true)).toEqual(['promiseBroken'])
    expect(await feelings(kess.id)).toBeNull()
    expect(await tick(30)).toEqual(['promiseBroken'])
    expect(await tick(31)).toEqual([])

    const mirasView = (await feelings(kess.id))[mira.id]
    expect(mirasView.trust).toBeLessThan(-20)
    expect(mirasView.why?.[0].text).toBe('broke their word: Bring her brother home')
    // She matters now.
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: mira.id } })).importance).toBeGreaterThan(1)

    // And the breaking is linked to the giving.
    const broke = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'character.promiseBroken' }, include: { causes: { include: { cause: true } } } })
    expect(broke.causes.map((c) => c.cause.type)).toEqual(['character.promiseMade'])
  })

  it('pays for a kept word, keeps the scene\'s own feelings, and records it with a faction', async () => {
    const vale = await prisma.faction.create({ data: { campaignId, name: 'House Vale' } })
    const lord = await prisma.nPC.create({ data: { campaignId, name: 'Lord Vale', factionId: vale.id, factionRole: 'LEADER' } })
    const oren = await prisma.character.create({ data: { campaignId, userId, name: 'Oren', stats: {} } })
    await scene(5, 'Oren', { consequences_add: [{ type: 'promise', description: 'Hold the ford', counterparty_name: 'House Vale' }] })
    await scene(6, 'Oren', {
      relationship_changes: [{ entity_id: lord.id, entity_name: 'Lord Vale', fear_delta: 5, reason: 'He saw them fight' }],
      promise_changes: [{ action: 'keep', to: 'House Vale', description: 'held the ford', outcome: 'Until dawn' }],
    })
    expect(await prisma.pledge.findFirstOrThrow({ where: { characterId: oren.id } })).toMatchObject({ status: 'KEPT', outcome: 'Until dawn', turnSettled: 6 })
    expect((await feelings(oren.id))[lord.id]).toMatchObject({ trust: 14, respect: 10, fear: 5 })
    expect(await prisma.factionStanding.findFirstOrThrow({ where: { characterId: oren.id } })).toMatchObject({ factionId: vale.id, value: 1 })
  })

  it('gives more time when asked, and lets the dead hold nobody to anything', async () => {
    const tam = await prisma.nPC.create({ data: { campaignId, name: 'Tam' } })
    const ilse = await prisma.character.create({ data: { campaignId, userId, name: 'Ilse', stats: {} } })
    await clock(1000, 10)
    await scene(10, 'Ilse', { promise_changes: [{ action: 'make', to: 'Tam', description: 'Repay the loan', due_in_days: 0 }] })
    await tick(40)
    await scene(11, 'Ilse', { promise_changes: [{ action: 'extend', to: 'Tam', description: 'Repay the loan', due_in_days: 5 }] })
    expect(await prisma.pledge.findFirstOrThrow({ where: { characterId: ilse.id } })).toMatchObject({ dueAtHours: 1120, overdueSince: null })

    await prisma.nPC.update({ where: { id: tam.id }, data: { isAlive: false } })
    await clock(2000, 12)
    await tick(41)
    await clock(2000, 20)
    expect(await tick(42)).toEqual([])
    expect((await prisma.pledge.findFirstOrThrow({ where: { characterId: ilse.id } })).status).toBe('RELEASED')
    expect((await feelings(ilse.id))?.[tam.id]).toBeUndefined()
  })

  const happens = async (turn: number, change: object) =>
    (await persistWorldEvents(campaignId, simTurn(turn), [{ campaignId, previousValue: 'x', newValue: 'y', reason: 'GM only', significant: true, importance: 'MAJOR', ...change } as any])).events[0].id
  const hears = (worldEventId: string, turnNumber: number, who: { characterId: string } | { npcId: string }) =>
    prisma.eventWitness.create({ data: { campaignId, worldEventId, grade: 'TOLD', turnNumber, ...who } })

  it('fails when somebody it depended on dies, but only as each side hears of it', async () => {
    const [toma, bryn] = await Promise.all(['Toma', 'Bryn'].map((name) => prisma.nPC.create({ data: { campaignId, name, isDiscovered: true } })))
    const wren = await prisma.character.create({ data: { campaignId, userId, name: 'Wren', stats: {} } })
    await scene(20, 'Wren', { promise_changes: [{ action: 'make', to: 'Bryn', description: 'Bring Toma home', needs_alive: 'toma' }] })
    await prisma.nPC.update({ where: { id: toma.id }, data: { isAlive: false } })
    const death = await happens(50, { entityType: 'NPC', entityId: toma.id, entityName: 'Toma', field: 'isAlive', previousValue: 'alive', newValue: 'deceased' })
    const pledge = () => prisma.pledge.findFirstOrThrow({ where: { characterId: wren.id } })

    expect(await tick(51)).toEqual([])
    expect((await pledge()).status).toBe('OPEN')

    await hears(death, 51, { characterId: wren.id })
    expect(await tick(52, true)).toEqual(['promiseFailed'])
    expect((await pledge()).status).toBe('OPEN')
    expect(await tick(52)).toEqual(['promiseFailed'])
    expect(await pledge()).toMatchObject({ status: 'FAILED', outcome: 'Toma is dead.', atFault: false, toUnaware: true })
    expect((await feelings(wren.id))?.[bryn.id]).toBeUndefined()

    await tick(53)
    expect((await pledge()).toUnaware).toBe(true)
    await hears(death, 53, { npcId: bryn.id })
    await tick(54)
    expect((await pledge()).toUnaware).toBe(false)
    expect((await feelings(wren.id))[bryn.id]).toMatchObject({ trust: -4, tension: 6 })
    await tick(55)
    expect((await feelings(wren.id))[bryn.id].trust).toBe(-4)
  })

  it('holds a character to a death they caused themselves', async () => {
    const [sera, cole] = await Promise.all(['Sera', 'Cole'].map((name) => prisma.nPC.create({ data: { campaignId, name, isDiscovered: true } })))
    const dax = await prisma.character.create({ data: { campaignId, userId, name: 'Dax', stats: {} } })
    await scene(21, 'Dax', { promise_changes: [{ action: 'make', to: 'Cole', description: 'Keep Sera safe', needs_alive: 'Sera' }] })
    await applyWorldUpdates(campaignId, { scene_text: '', world_updates: { npc_changes: [{ npc_name_or_id: 'Sera', changes: { harm_damage: 6, harm_damage_dealt_by: 'Dax' } }] } } as any, sceneTurn(22), true, undefined, [], [dax.id])
    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: sera.id } })).isAlive).toBe(false)
    const { id } = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, targetId: sera.id, type: 'npc.isAlive' } })
    await prisma.eventWitness.createMany({ data: [{ campaignId, worldEventId: id, characterId: dax.id, grade: 'WITNESSED', turnNumber: 60 }, { campaignId, worldEventId: id, npcId: cole.id, grade: 'TOLD', turnNumber: 60 }], skipDuplicates: true })
    await tick(61)
    await tick(62)
    expect(await prisma.pledge.findFirstOrThrow({ where: { characterId: dax.id } })).toMatchObject({ status: 'FAILED', atFault: true })
    expect((await feelings(dax.id))[cole.id].trust).toBe(-22)
  })

  it('weighs any news a character hears against what they promised, once', async () => {
    const mine = await prisma.location.create({ data: { campaignId, name: 'The Salt Mines', isDiscovered: true } })
    const guild = await prisma.faction.create({ data: { campaignId, name: 'Salters Guild', isDiscovered: true } })
    const head = await prisma.nPC.create({ data: { campaignId, name: 'Head Salter', factionId: guild.id, factionRole: 'LEADER' } })
    const juno = await prisma.character.create({ data: { campaignId, userId, name: 'Juno', stats: {} } })
    await prisma.worldMeta.update({ where: { campaignId }, data: { simulationTurn: 70 } })
    await scene(23, 'Juno', { promise_changes: [
      { action: 'make', to: 'Salters Guild', description: 'Keep the pumps running', about: ['the salt mines'] },
      { action: 'make', description: 'Learn to swim' },
    ] })
    const fall = await happens(71, { entityType: 'FACTION', entityId: guild.id, entityName: 'Salters Guild', field: 'territoryContested', relatedIds: [mine.id] })

    // Nobody has told her.
    await reviewPledges(campaignId, simTurn(71))
    expect(judgePledges).not.toHaveBeenCalled()

    await hears(fall, 72, { characterId: juno.id })
    judgePledges.mockResolvedValueOnce(null)
    await reviewPledges(campaignId, simTurn(72))
    judgePledges.mockResolvedValueOnce([{ promise: 1, verdict: 'stands' }])
    await reviewPledges(campaignId, simTurn(73))
    await reviewPledges(campaignId, simTurn(74))
    // Asked again after a failure, and not after an answer.
    expect(judgePledges).toHaveBeenCalledTimes(2)
    expect(judgePledges.mock.calls[1][1]).toHaveLength(1)
    expect(JSON.stringify(judgePledges.mock.calls[1][1])).not.toContain('GM only')
    const open = await prisma.pledge.findMany({ where: { characterId: juno.id, status: 'OPEN' } })
    expect([...(await loadPledgeNews(campaignId, open)).values()]).toHaveLength(1)
    const { worldSummary } = await buildWorldSummaryForAI(campaignId)
    expect(JSON.stringify(worldSummary)).toContain('HEARD SINCE')

    const lost = await happens(75, { entityType: 'FACTION', entityId: guild.id, entityName: 'Salters Guild', field: 'collapsed' })
    await hears(lost, 75, { characterId: juno.id })
    judgePledges.mockResolvedValueOnce([{ promise: 1, verdict: 'impossible', news: 2, because: 'The guild that ran the pumps is gone.' }])
    await reviewPledges(campaignId, simTurn(75))
    const pledge = () => prisma.pledge.findFirstOrThrow({ where: { characterId: juno.id, toFactionId: guild.id } })
    expect(await pledge()).toMatchObject({ status: 'FAILED', outcome: 'The guild that ran the pumps is gone.', toUnaware: true, endedByEventId: lost })
    const event = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'character.promiseFailed', targetId: juno.id }, include: { causes: true } })
    expect(event.causes.map((c) => c.causeId)).toContain(lost)
    expect((await loadPledgeEndings(campaignId, juno.id)).get('Keep the pumps running')).toBe(event.id)

    await scene(24, 'Juno', { promise_changes: [{ action: 'keep', description: 'Learn to swim' }] })
    expect(await prisma.pledge.findFirstOrThrow({ where: { characterId: juno.id, status: 'KEPT' } })).toMatchObject({ sceneMadeId: 'scene-23', sceneSettledId: 'scene-24' })

    await tick(76)
    expect((await pledge()).toUnaware).toBe(true)
    await hears(lost, 76, { npcId: head.id })
    await tick(77)
    expect((await feelings(juno.id))[head.id].trust).toBe(-4)
    // Bad luck is not a mark against them with the whole faction.
    expect(await prisma.factionStanding.count({ where: { characterId: juno.id } })).toBe(0)
  })

  it('takes the promises a new character starts with', async () => {
    const mira = await prisma.nPC.findFirstOrThrow({ where: { campaignId, name: 'Mira' } })
    const made = await createCharacter(campaignId, userId, { name: 'Sable', stats: {}, consequences: { promises: ['Repay mira for the horse', ' '], enemies: ['Rusk'] } } as any)
    const { id } = await prisma.character.findFirstOrThrow({ where: { campaignId, name: 'Sable' } })
    expect(made).toBeTruthy()
    expect(await prisma.pledge.findMany({ where: { characterId: id } })).toMatchObject([{ description: 'Repay mira for the horse', toNpcId: mira.id }])
    expect((await prisma.character.findUniqueOrThrow({ where: { id } })).consequences).toEqual({ enemies: ['Rusk'] })
  })

  it('carries over the promises old characters had made', async () => {
    const mira = await prisma.nPC.findFirstOrThrow({ where: { campaignId, name: 'Mira' } })
    const old = await prisma.character.create({
      data: { campaignId, userId, name: 'Vesper', stats: {}, consequences: {
        promises: ['Avenge the fallen', { text: 'Protect Mira from the Court', status: 'active', since: 4 }, { text: 'Bury him', status: 'resolved', since: 2, resolvedAt: 3 }, ''],
        enemies: [{ text: 'Rusk', status: 'active' }],
        enemys: [{ text: 'The Court', status: 'active' }],
      } },
    })
    const sql = readFileSync('prisma/migrations/20261231030000_pledges/migration.sql', 'utf8')
    const start = sql.indexOf('INSERT INTO "Pledge"')
    // Everybody else in this database keeps their JSON as it is.
    for (const statement of sql.slice(start).split(/;\s*\n/).filter((s) => s.trim())) {
      await prisma.$executeRawUnsafe(
        statement
          .replace('WHERE jsonb_typeof(e) IN', `WHERE c."id" = '${old.id}' AND jsonb_typeof(e) IN`)
          .replace('WHERE jsonb_typeof("consequences")', `WHERE "id" = '${old.id}' AND jsonb_typeof("consequences")`)
      )
    }
    const rows = await prisma.pledge.findMany({ where: { characterId: old.id }, orderBy: { description: 'asc' } })
    expect(rows.map((r) => [r.description, r.toNpcId, r.status, r.turnMade, r.turnSettled])).toEqual([
      ['Avenge the fallen', null, 'OPEN', 0, null],
      ['Bury him', null, 'RELEASED', 2, 3],
      ['Protect Mira from the Court', mira.id, 'OPEN', 4, null],
    ])
    expect((await prisma.character.findUniqueOrThrow({ where: { id: old.id } })).consequences).toEqual({
      enemies: [{ text: 'Rusk', status: 'active' }, { text: 'The Court', status: 'active' }],
    })
  })
})
