// One insult, followed all the way to somebody else's throne room, against
// real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run grudge.liveDb

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { applyWorldUpdates } from '../../stateUpdater'
import { sceneTurn, simTurn } from '../../turnClock'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { buildUserPrompt } from '@/lib/ai/scenePrompt'
import { persistWorldEvents } from '../worldEventLog'
import { tickAllegiance, tickTestimony } from '../allegianceTick'
import type { RegardMap } from '../../regard'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('an insulted aide (real database)', () => {
  let campaignId: string
  let userId: string

  beforeAll(async () => {
    const campaign = await prisma.campaign.create({ data: { title: 'Grudge Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaignId = campaign.id
    userId = (await prisma.user.create({ data: { email: `grudge-${campaignId}@test.invalid`, password: 'x' } })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    await prisma.worldMeta.create({ data: { campaignId } })
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('is bought by a richer house, tells its lord, and costs the character their welcome', async () => {
    const vale = await prisma.faction.create({ data: { campaignId, name: 'House Vale', resources: 10, isDiscovered: true } })
    const court = await prisma.faction.create({ data: { campaignId, name: 'Iron Court', resources: 90, isDiscovered: true } })
    const lord = await prisma.nPC.create({
      data: { campaignId, name: 'Lord Harrow', importance: 4, factionId: court.id, factionRole: 'LEADER' },
    })
    const kess = await prisma.character.create({ data: { campaignId, userId, name: 'Kess', stats: {} } })
    await prisma.factionStanding.create({ data: { campaignId, characterId: kess.id, factionId: court.id, value: 1 } })

    // The scene: a new, minor aide of House Vale is humiliated.
    await applyWorldUpdates(campaignId, {
      scene_text: '', world_updates: {
        npc_changes: [{ npc_name_or_id: 'Mira', is_new: true, changes: { description: 'An aide.', serves_faction: 'House Vale' } }],
        pc_changes: [{ character_name_or_id: 'Kess', changes: { relationship_changes: [{
          entity_id: 'Mira', entity_name: 'Mira', trust_delta: -12, respect_delta: -10, tension_delta: 12, reason: 'Kess mocked Mira in front of the court',
        }] } }],
      },
    } as any, sceneTurn(1))
    const mira = await prisma.nPC.findFirstOrThrow({ where: { campaignId, name: 'Mira' } })
    expect(mira).toMatchObject({ factionId: vale.id, importance: 2 })

    const news: string[] = []
    // Whether somebody gets an offer is chance, keyed on a random id. Sixty
    // turns left one run in 2,500 without one.
    for (let turn = 1; turn <= 150; turn++) {
      const ctx = { campaignId, turnNumber: simTurn(turn), factionCap: 10, npcCap: 20, dryRun: false, db: prisma }
      const changes = [...(await tickAllegiance(ctx)).changes, ...(await tickTestimony(ctx)).changes]
      await persistWorldEvents(campaignId, simTurn(turn), changes)
      news.push(...changes.filter((c) => c.significant).map((c) => `${c.field}:${c.entityName}`))
    }

    expect((await prisma.nPC.findUniqueOrThrow({ where: { id: mira.id } })).factionId).toBe(court.id)
    expect(news.filter((n) => n === 'allegiance:Mira')).toHaveLength(1)
    // Said once, however many turns pass.
    expect(news.filter((n) => n === 'testimony:Iron Court')).toHaveLength(1)
    const standing = await prisma.factionStanding.findFirstOrThrow({ where: { characterId: kess.id, factionId: court.id } })
    expect(standing.value).toBe(0)

    const feelings = (await prisma.character.findUniqueOrThrow({ where: { id: kess.id } })).relationships as unknown as RegardMap
    expect(feelings[lord.id]).toMatchObject({
      trust: -10, tension: 10, why: [{ text: 'Mira spoke against them: Kess mocked Mira in front of the court' }],
    })

    // And the storyteller is told, by name, about both of them.
    const { worldSummary } = await buildWorldSummaryForAI(campaignId)
    const prompt = buildUserPrompt({ world_summary: worldSummary, player_actions: [], action_mechanics: [], current_scene_intro: '' } as any)
    expect(prompt).toContain('Mira: trust -12, tension 12, respect -10, fear 0 (because: Kess mocked Mira in front of the court)')
    expect(prompt).toContain('Lord Harrow: trust -10')
    expect(prompt).toMatch(/• Mira - .*Iron Court \(member\)/)
  })
})
