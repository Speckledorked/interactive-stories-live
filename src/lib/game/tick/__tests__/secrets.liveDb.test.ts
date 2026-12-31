// A secret from two people knowing it to everybody hearing it, against real
// Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run secrets.liveDb

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { applyWorldUpdates } from '../../stateUpdater'
import { roomForSecrets, secretRef, secretsForPlayer, secretsForScene, secretsKnownTo } from '../../secrets'
import { sceneTurn, simTurn } from '../../turnClock'
import { createNPCsForCampaign } from '@/lib/templates/campaign-templates'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { persistWorldEvents } from '../worldEventLog'
import { tickSecrets } from '../secretTick'
import type { RegardMap } from '../../regard'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('secrets (real database)', () => {
  const campaigns: string[] = []
  let userId: string

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `secret-${Date.now()}@test.invalid`, password: 'x' } })).id
  })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Secret Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId } })
    const npc = (name: string, data: object = {}) => prisma.nPC.create({ data: { campaignId, name, isDiscovered: true, ...data } })
    const character = (name: string, data: object = {}) => prisma.character.create({ data: { campaignId, userId, name, stats: {}, ...data } })
    const report = (secret_changes: object[], present: string[] = [], sceneOrigin = true) =>
      applyWorldUpdates(campaignId, { scene_text: '', world_updates: { secret_changes } } as any, sceneTurn(1), sceneOrigin, undefined, [], present)
    const only = () => prisma.secret.findFirstOrThrow({ where: { campaignId }, include: { knowers: true } })
    const tick = async (turn: number, dryRun = false) => {
      const { changes } = await tickSecrets({ campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun, db: prisma } as any)
      if (!dryRun) await persistWorldEvents(campaignId, simTurn(turn), changes)
      return changes
    }
    /** Run turns until something of this kind happens, and say when. */
    const until = async (field: string, from = 1, most = 400) => {
      for (let turn = from; turn < from + most; turn++) if ((await tick(turn)).some((c) => c.field === field)) return turn
      throw new Error(`no ${field} in ${most} turns`)
    }
    return { campaignId, npc, character, report, only, tick, until }
  }

  it('is known to exactly two people until a character works it out', async () => {
    const w = await world()
    const [rusk, mira] = [await w.npc('Rusk'), await w.npc('Mira')]
    const kess = await w.character('Kess')
    await w.report([{ action: 'new', about: 'rusk', secret: 'Sold the gate codes to the raiders', known_by: ['Rusk', 'Mira', 'Nobody Real'], weight: 'ruinous' }])
    const secret = await w.only()
    expect(secret).toMatchObject({ npcId: rusk.id, weight: 3 })
    expect(secret.knowers.map((k) => k.npcId).sort()).toEqual([rusk.id, mira.id].sort())

    // Said again, it is the same secret.
    await w.report([{ action: 'new', about: 'Rusk', secret: 'He sold the gate codes to raiders', known_by: ['Rusk'] }])
    expect(await prisma.secret.count({ where: { campaignId: w.campaignId } })).toBe(1)

    // The storyteller is told for the scene. Nothing else that reads the
    // world summary ever is, because some of it answers players directly.
    const lines = await secretsForScene(w.campaignId, { npcIds: [mira.id], characterIds: [kess.id] })
    expect(lines.join()).toContain('Known only to: Rusk, Mira.')
    expect(JSON.stringify((await buildWorldSummaryForAI(w.campaignId)).worldSummary)).not.toContain('gate codes')
    expect(await secretsForPlayer(kess.id)).toEqual({ mine: [], known: [], suspected: [] })

    const id = secretRef(secret.id)
    await w.report([{ action: 'suspect', id, who: ['Kess'], how: 'Raider coin in his desk.' }])
    const hunch = await secretsForPlayer(kess.id)
    expect(hunch.suspected).toEqual([{ id: secret.id, about: 'Rusk', clue: 'Raider coin in his desk.' }])
    expect(JSON.stringify(hunch)).not.toContain('gate codes')
    expect(await secretsKnownTo(kess.id)).toEqual([])

    await w.report([{ action: 'learn', id, who: ['Kess'], how: 'Mira confessed.' }, { action: 'suspect', id, who: ['Kess'], how: 'Another clue.' }])
    expect((await secretsForPlayer(kess.id)).known).toMatchObject([{ about: 'Rusk', text: 'Sold the gate codes to the raiders', how: 'Mira confessed.', out: false }])
    expect(await secretsKnownTo(kess.id)).toEqual(['Sold the gate codes to the raiders'])
  })

  it('comes out through a rival, shakes the house, and is learnt only as word arrives', async () => {
    const w = await world()
    const house = await prisma.faction.create({ data: { campaignId: w.campaignId, name: 'House Vale', stability: 60, isDiscovered: true } })
    const lord = await w.npc('Lord Vale', { factionId: house.id, factionRole: 'LEADER' })
    const rival = await w.npc('Sable')
    const kess = await w.character('Kess')
    const [npcAId, npcBId] = [lord.id, rival.id].sort()
    await prisma.npcTie.create({ data: { campaignId: w.campaignId, npcAId, npcBId, type: 'RIVAL' } })
    await w.report([{ action: 'new', about: 'Lord Vale', secret: 'Is no Vale at all', true_identity: 'Jon the stablehand', known_by: ['Sable'], weight: 'ruinous' }])

    const turn = await w.until('secretExposed')
    const event = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'npc.secretExposed' } })
    expect(`${event.reason} ${event.newValue}`).not.toContain('Is no Vale')
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: house.id } })).stability).toBe(51)
    const shaken = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'faction.stability' }, include: { causes: true } })
    expect(shaken.causes.map((c) => c.causeId)).toEqual([event.id])

    await w.tick(turn + 1)
    expect((await secretsForPlayer(kess.id)).known).toEqual([])
    await prisma.eventWitness.create({ data: { campaignId: w.campaignId, worldEventId: event.id, characterId: kess.id, grade: 'TOLD', turnNumber: turn + 1 } })
    await w.tick(turn + 2)
    expect((await secretsForPlayer(kess.id)).known).toMatchObject([{ about: 'Lord Vale', trueIdentity: 'Jon the stablehand', out: true }])
  })

  it('spreads between friends one at a time, and a preview changes nothing', async () => {
    const w = await world()
    const tavern = await prisma.location.create({ data: { campaignId: w.campaignId, name: 'Tavern' } })
    const [a, b, far] = [await w.npc('Ada', { locationId: tavern.id }), await w.npc('Bo', { locationId: tavern.id }), await w.npc('Far Away')]
    await w.report([{ action: 'new', about: 'Ada', secret: 'Waters the ale', weight: 'minor' }])
    for (let turn = 1; turn < 200; turn++) await w.tick(turn, true)
    expect((await w.only()).knowers.map((k) => k.npcId)).toEqual([a.id])
    await w.until('secretShared')
    expect((await w.only()).knowers.map((k) => k.npcId).sort()).toEqual([a.id, b.id].sort())
    expect((await w.only()).knowers.map((k) => k.npcId)).not.toContain(far.id)
  })

  it("keeps a player's leak from them until they hear, and costs the trust of whoever was fooled", async () => {
    const w = await world()
    const [friend, enemy] = [await w.npc('Tam'), await w.npc('Greer')]
    const kess = await w.character('Kess', { relationships: { [friend.id]: { trust: 40, tension: 0, respect: 10, fear: 0 }, [enemy.id]: { trust: -60, tension: 40, respect: 0, fear: 0 } } })
    await w.report([{ action: 'new', about: 'Kess', secret: 'Deserted the Third Legion', known_by: ['Kess'] }])
    const { id } = await w.only()
    // Greer overheard. Kess has no idea.
    await w.report([{ action: 'learn', id: secretRef(id), who: ['Greer'], how: 'Listened at the door.' }])
    const mine = async () => (await secretsForPlayer(kess.id)).mine
    expect(await mine()).toMatchObject([{ toldTo: [], out: false, canForget: true }])

    const turn = await w.until('secretExposed')
    expect(await mine()).toMatchObject([{ out: false }])
    const event = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId: w.campaignId, type: 'character.secretExposed' } })
    await prisma.eventWitness.createMany({ data: [{ campaignId: w.campaignId, worldEventId: event.id, characterId: kess.id, grade: 'TOLD', turnNumber: turn }, { campaignId: w.campaignId, worldEventId: event.id, npcId: friend.id, grade: 'TOLD', turnNumber: turn }] })
    await w.tick(turn + 1)
    await w.tick(turn + 2)
    expect(await mine()).toMatchObject([{ out: true, canForget: false }])
    const feelings = (await prisma.character.findUniqueOrThrow({ where: { id: kess.id } })).relationships as unknown as RegardMap
    expect(feelings[friend.id]).toMatchObject({ trust: 28, respect: 4, tension: 8 })
    expect(feelings[enemy.id].trust).toBe(-60)
  })

  it('is never let out by somebody devoted to the character', async () => {
    const w = await world()
    const tavern = await prisma.location.create({ data: { campaignId: w.campaignId, name: 'Tavern' } })
    const friend = await w.npc('Tam', { locationId: tavern.id })
    await w.npc('Bo', { locationId: tavern.id })
    await w.character('Kess', { relationships: { [friend.id]: { trust: 40, tension: 0, respect: 10, fear: 0 } } })
    await w.report([{ action: 'new', about: 'Kess', secret: 'Deserted', known_by: ['Tam'] }])
    for (let turn = 1; turn < 150; turn++) expect(await w.tick(turn)).toEqual([])
  })

  it('exposed in a scene, everybody there knows', async () => {
    const w = await world()
    await w.npc('Rusk')
    const [kess, away] = [await w.character('Kess'), await w.character('Away')]
    await w.report([{ action: 'new', about: 'Rusk', secret: 'Sold the gate codes' }])
    await w.report([{ action: 'expose', secret: 'sold the gate codes', how: 'Read out at court.' }], [kess.id])
    expect((await secretsForPlayer(kess.id)).known).toMatchObject([{ out: true }])
    expect((await secretsForPlayer(away.id)).known).toEqual([])
    expect((await secretsForScene(w.campaignId, { npcIds: [], characterIds: [kess.id] })).join()).toContain('THIS IS OUT (Read out at court.)')
  })

  it('offscreen may add secrets, but never about or known to a player character', async () => {
    const w = await world()
    await w.npc('Rusk')
    await w.character('Kess')
    expect(await roomForSecrets(w.campaignId)).toEqual({ count: 2, alreadyAbout: [] })
    await w.report([
      { action: 'new', about: 'Kess', secret: 'Is a spy' },
      { action: 'new', about: 'Rusk', secret: 'Fears the dark', known_by: ['Kess'] },
      { action: 'new', about: 'Rusk', secret: 'Writes to the enemy' },
      { action: 'expose', secret: 'Writes to the enemy' },
    ], [], false)
    expect(await prisma.secret.findMany({ where: { campaignId: w.campaignId } })).toMatchObject([{ content: 'Writes to the enemy', exposedTurn: null }])
    expect((await roomForSecrets(w.campaignId)).alreadyAbout).toEqual(['Rusk'])
  })

  it('starts a new world with people who hide things together', async () => {
    const w = await world()
    await createNPCsForCampaign(w.campaignId, prisma, [
      { name: 'Ilse', description: 'A baker', importance: 2, secret: { content: 'Hides deserters in the cellar', sharedWith: ['Pim'] } },
      { name: 'Pim', description: 'A miller', importance: 2 },
    ])
    expect((await w.only()).knowers).toHaveLength(2)
  })
})
