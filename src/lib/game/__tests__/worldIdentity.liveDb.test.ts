// Giving a world its own attributes and abilities, against real Postgres.
// Only the model is stood in for. Opt-in: RUN_DB_TESTS=1

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

const model = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/chatCompletion', () => ({ callChatCompletion: model }))
vi.mock('@/lib/ai/provider', async (original) => ({ ...(await original<object>()), chatApiKey: () => 'k' }))
vi.mock('@/lib/ai/loreRetrieval', () => ({ retrieveRelevantLore: vi.fn(async () => []) }))

import { prisma } from '@/lib/prisma'
import { FANTASY_TEMPLATE } from '@/lib/templates/campaign-templates'
import { slugifyCapabilityKey } from '../capabilities'
import { shownStats } from '../statLabels'
import { missingFrom } from '../worldUpdate/missing'
import { settleAfterImport, settleIdentity } from '../worldIdentity'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('a world\'s own attributes and abilities (real database)', () => {
  let campaignId: string
  let userId: string
  let jobId: string
  const invented = Object.fromEntries((['cool', 'hard', 'hot', 'sharp', 'weird'] as const).map((k, i) => [k, { label: ['Steady Spirit', 'Raw Power', 'Presence', 'Keen Sight', 'Essence Resonance'][i], description: 'd' }]))
  const lore = (title: string, content: string) => prisma.loreEntry.create({ data: { campaignId, jobId, title, content, contentHash: `${title}${Math.random()}` } })
  const attributes = { stated: true, attributes: ['Power', 'Speed', 'Spirit', 'Recovery'].map((name) => ({ name, measures: 'm' })), used_for: { cool: ['Recovery'], hard: ['Power'], hot: ['Spirit'], sharp: ['Speed'], weird: ['Spirit'] } }
  const ability = (name: string, over = {}) => ({ group: 'Essence Magic', name, description: `what ${name} does`, tier: 1, ...over })
  const abilities = [ability('Spell Aptitude', { replaces: 'Cantrips' }), ability('Ritual Magic', { tier: 2, requires: 'Spell Aptitude', replaces: 'Ritual Casting' }), ability('Power Bond'), ability('Power Thief', { tier: 2, requires: 'Power Bond' }), ability('Unheard Art')]
  const answer = (forAttributes: unknown, forAbilities: unknown) => model.mockImplementation(async ({ userPrompt }: { userPrompt: string }) =>
    ({ ok: true, usage: {}, content: JSON.stringify(userPrompt.includes('"used_for"') ? forAttributes : { abilities: forAbilities }) }))
  const labels = async () => {
    const { statLabels } = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })
    return shownStats(statLabels).map((k) => (statLabels as any)[k].label).sort()
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    userId = (await prisma.user.create({ data: { email: `identity-${Date.now()}-${Math.random()}@test.example`, password: 'x' } })).id
    campaignId = (await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't', statLabels: invented } })).id
    jobId = (await prisma.loreImportJob.create({ data: { campaignId, sourceType: 'WIKI', sourceUrl: 'https://w.example', status: 'COMPLETED', essentialPages: 5 } })).id
    await lore('Attributes', 'Four attributes: Power, Speed, Spirit, Recovery.')
    await lore('Magic', 'Ritual Magic. Power Bond. Power Thief. Spell Aptitude. Monster Tracking.')
    answer(attributes, abilities)
  })
  afterEach(async () => {
    await prisma.campaign.deleteMany({ where: { id: campaignId } })
    await prisma.user.deleteMany({ where: { id: userId } })
  })
  afterAll(() => prisma.$disconnect())

  const stockWorld = async () => {
    for (const { name, domain, description, tier } of FANTASY_TEMPLATE.capabilityTemplates!) {
      await prisma.campaignCapability.create({ data: { campaignId, key: slugifyCapabilityKey(name), name, domain, description, tier } })
    }
    const at = async (name: string) => (await prisma.campaignCapability.findFirstOrThrow({ where: { campaignId, name } })).id
    const character = await prisma.character.create({
      data: {
        campaignId, userId, name: 'Jo', stats: { cool: 0, hard: 0, hot: 1, sharp: 1, weird: 0 },
        statUsage: { hot: { uses: 4, successes: 3, failures: 1, lastGrowthTurn: 2 }, weird: { uses: 2, successes: 1, failures: 1 } },
        capabilities: { create: [
          { capabilityId: await at('Cantrips'), state: 'UNLOCKED', proficiency: 40, framedLabel: 'Cantrips' },
          { capabilityId: await at('Ritual Casting'), state: 'GLIMPSED' },
        ] },
      },
    })
    await prisma.campaignArchetype.create({ data: { campaignId, name: 'Smith', description: 'd', suggestedStats: { cool: 0, hard: 0, hot: 1, sharp: 0, weird: 1 }, glimpseCapabilityKeys: ['cantrips', 'bladework'] } })
    return character.id
  }

  it('replaces stock names in place, so nobody loses what they learned', async () => {
    const who = await stockWorld()
    expect((await missingFrom(campaignId)).missing).toContain('identity')
    const done = await settleIdentity(campaignId)
    expect(done).toMatchObject({ fromLore: true, failed: false, abilities: { renamed: [['Cantrips', 'Spell Aptitude'], ['Ritual Casting', 'Ritual Magic']] } })
    expect(await labels()).toEqual(['Power', 'Recovery', 'Speed', 'Spirit'])

    const character = await prisma.character.findUniqueOrThrow({ where: { id: who }, include: { capabilities: { include: { capability: { include: { prerequisites: true } } }, orderBy: { proficiency: 'desc' } } } })
    expect(character.stats).toEqual({ cool: 0, hard: 0, hot: 1, sharp: 1 })
    expect(character.statUsage).toEqual({ hot: { uses: 6, successes: 4, failures: 2, lastGrowthTurn: 2 } })
    expect(character.capabilities.map((c) => [c.capability.name, c.state, c.proficiency, c.framedLabel])).toEqual([['Spell Aptitude', 'UNLOCKED', 40, null], ['Ritual Magic', 'GLIMPSED', 0, null]])
    expect(character.capabilities[1].capability.prerequisites.map((p) => p.prerequisiteCapabilityId)).toEqual([character.capabilities[0].capabilityId])

    expect((await prisma.campaignCapability.findMany({ where: { campaignId } })).map((c) => c.name).sort()).toEqual(['Power Bond', 'Power Thief', 'Ritual Magic', 'Spell Aptitude'])
    const card = await prisma.campaignArchetype.findFirstOrThrow({ where: { campaignId } })
    expect(card.glimpseCapabilityKeys).toEqual(['spell-aptitude'])
    expect(card.suggestedStats).toEqual({ cool: 0, hard: 0, hot: 2, sharp: 0 })
    expect((await missingFrom(campaignId)).missing).not.toContain('identity')
  })

  it('drops invented abilities nobody has, keeps the wiki\'s and any the story made, and rewrites moves naming old attributes', async () => {
    for (const [name, isNarrated] of [['Whisperwood Pact', false], ['Monster Tracking', false], ['Found In Play', true]] as const) {
      await prisma.campaignCapability.create({ data: { campaignId, key: slugifyCapabilityKey(name), name, domain: 'Lore', isNarrated } })
    }
    const move = (name: string, trigger: string, baseMoveKey: string) => prisma.move.create({ data: { campaignId, name, trigger, description: 'd', rollType: 'r', baseMoveKey, outcomes: {} } as any })
    await move('A', 'you call on your Keen Sight', 'read_situation')
    await move('B', 'you run', 'act_under_fire')
    const done = await settleIdentity(campaignId)
    expect(done.abilities!.dropped).toEqual(['Whisperwood Pact'])
    const names = (await prisma.campaignCapability.findMany({ where: { campaignId } })).map((c) => c.name)
    expect(names).toEqual(expect.arrayContaining(['Monster Tracking', 'Found In Play', 'Power Bond']))
    expect((await prisma.move.findMany({ where: { campaignId } })).map((m) => m.name)).toEqual(['B'])
  })

  it('leaves everything alone when nothing usable comes back, and says so', async () => {
    await stockWorld()
    model.mockResolvedValue({ ok: false, status: 500 })
    expect(await settleIdentity(campaignId)).toEqual({ attributes: null, fromLore: false, abilities: null, failed: true })
    expect(await prisma.campaignCapability.count({ where: { campaignId, name: 'Cantrips' } })).toBe(1)
  })

  it('reads the attributes once the rest of the wiki is in, but never under somebody\'s feet', async () => {
    await settleAfterImport(campaignId)
    expect(await labels()).toEqual(['Power', 'Recovery', 'Speed', 'Spirit'])
    model.mockClear()
    await settleAfterImport(campaignId)
    expect(model).not.toHaveBeenCalled()

    await prisma.campaign.update({ where: { id: campaignId }, data: { statLabels: invented as object } })
    await prisma.character.create({ data: { campaignId, userId, name: 'Jo' } })
    await settleAfterImport(campaignId)
    expect(model).not.toHaveBeenCalled()
  })
})
