// What the storyteller is told about places and roads, and the clock it is
// held to, against real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run places.liveDb

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { buildOptimizedWorldSummary, buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { buildUserPrompt } from '@/lib/ai/scenePrompt'
import { hoursTravelled, whereTheyStand } from '../../travelTime'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('places as the storyteller sees them (real database)', () => {
  let campaignId: string
  let userId: string
  let characterId: string
  const ids: Record<string, string> = {}
  const place = async (name: string, over: object = {}) =>
    (ids[name] = (await prisma.location.create({ data: { campaignId, name, isDiscovered: true, locationType: 'town', conditionScore: 60, ...over } })).id)
  const road = (a: string, b: string, distance: number) => {
    const [locationAId, locationBId] = [ids[a], ids[b]].sort()
    return prisma.locationAdjacency.create({ data: { campaignId, locationAId, locationBId, distance } })
  }
  const told = async (build: typeof buildWorldSummaryForAI | typeof buildOptimizedWorldSummary) => {
    const { worldSummary } = build === buildWorldSummaryForAI ? await buildWorldSummaryForAI(campaignId) : await buildOptimizedWorldSummary(campaignId, 12)
    return buildUserPrompt({ campaign_universe: 'x', ai_system_prompt: 'x', world_summary: worldSummary, current_scene_intro: '', player_actions: [] } as any)
  }
  const line = (prompt: string, name: string) => prompt.split('\n').find((l) => l.startsWith(`• ${name}`))!

  beforeEach(async () => {
    campaignId = (await prisma.campaign.create({ data: { title: 'Places', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })).id
    userId = (await prisma.user.create({ data: { email: `places-${campaignId}@example.com`, password: 'x' } as any })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 30 } })
    await place('Millford', { terrain: 'river', region: 'The Vale' })
    await place('The Heron', { locationType: 'tavern' })
    await place('Ashgate', { conditionScore: 12, population: 6, terrain: 'mountains' })
    await place('Coldharbour', { population: 5000 })
    await place('Secret Vale', { isDiscovered: false })
    await road('Millford', 'The Heron', 1)
    await road('Millford', 'Ashgate', 2)
    await road('Ashgate', 'Coldharbour', 1)
    await road('Millford', 'Secret Vale', 1)
    characterId = (await prisma.character.create({
      data: { campaignId, userId, name: 'Wren', stats: {}, currentLocation: 'The Heron', locationId: ids['The Heron'] },
    })).id
    await prisma.supplyRoute.createMany({ data: [
      { campaignId, fromLocationId: ids.Coldharbour, toLocationId: ids['Secret Vale'], isBlockaded: true },
      { campaignId, fromLocationId: ids.Coldharbour, toLocationId: ids.Millford },
    ] })
    await prisma.worldEvent.create({ data: {
      campaignId, turnNumber: 28, type: 'location_population.populationFlight', targetType: 'LOCATION_POPULATION', targetId: ids.Ashgate, targetName: 'Ashgate', reason: 'They ran.', origin: 'tick', field: 'populationFlight',
    } as any })
  })
  afterEach(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } })
    await prisma.user.delete({ where: { id: userId } })
  })
  afterAll(() => prisma.$disconnect())

  it.each([buildWorldSummaryForAI, buildOptimizedWorldSummary])('tells it what has become of a place and how far it is', async (build) => {
    let prompt = await told(build)
    expect(line(prompt, 'Ashgate')).toContain('Lies in the mountains | Right now: in ruins; all but empty of people; many of its people have fled lately')
    expect(line(prompt, 'Coldharbour')).toContain('home to thousands; trade on one of its roads is not getting through')
    expect(line(prompt, 'The Heron')).toContain('THE PARTY IS HERE')
    expect(line(prompt, 'Millford [')).toContain('THE PARTY IS HERE | Lies on a river, The Vale')
    expect(prompt).toContain('From Millford, on foot: Ashgate about 2 days; Coldharbour about 3 days')
    expect(prompt).not.toContain('Secret Vale')

    await prisma.supplyRoute.updateMany({ where: { campaignId }, data: { isBlockaded: true } })
    prompt = await told(build)
    expect(line(prompt, 'Millford [')).toContain('cut off: the trade that supplies it is not getting through')
  })

  it.each([buildWorldSummaryForAI, buildOptimizedWorldSummary])('describes whoever is in the scene, however minor', async (build) => {
    for (const name of ['Tam Reed', 'Old Hob']) await prisma.nPC.create({ data: { campaignId, name, importance: 1, isDiscovered: true, description: `${name} of the quay.` } })
    const scene = 'Tam Reed looks up.'
    const { worldSummary } = build === buildWorldSummaryForAI ? await buildWorldSummaryForAI(campaignId, null, scene) : await buildOptimizedWorldSummary(campaignId, 12, null, scene)
    const prompt = buildUserPrompt({ campaign_universe: 'x', ai_system_prompt: 'x', world_summary: worldSummary, current_scene_intro: '', player_actions: [] } as any)
    expect(line(prompt, 'Tam Reed')).toContain('Tam Reed of the quay.')
    expect(line(prompt, 'Old Hob')).toBeUndefined()
  })

  it('makes a journey take as long as the road', async () => {
    const before = await whereTheyStand(campaignId, [characterId])
    expect(await hoursTravelled(campaignId, before, 24)).toBe(0)
    await prisma.character.update({ where: { id: characterId }, data: { locationId: ids.Millford } })
    expect(await hoursTravelled(campaignId, before, 24)).toBe(0)
    await prisma.character.update({ where: { id: characterId }, data: { locationId: ids.Coldharbour } })
    expect(await hoursTravelled(campaignId, before, 24)).toBe(36)
  })
})
