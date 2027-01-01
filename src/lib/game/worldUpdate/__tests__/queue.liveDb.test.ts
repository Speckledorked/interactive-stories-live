// A whole world update against real Postgres, one worker run at a time. What
// calls a model or a wiki is stood in for. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run worldUpdate/__tests__/queue.liveDb

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

vi.mock('@/lib/jobs/kickInternalWorker', () => ({ kickInternalWorker: vi.fn() }))
vi.mock('@/lib/lore/reseedWorld', () => ({ reseedWorldFromLore: vi.fn() }))
vi.mock('@/lib/lore/loreDigest', () => ({ buildLoreDigest: vi.fn(async () => null) }))
vi.mock('@/lib/ai/moveFlavor', async (original) => ({ ...(await original<object>()), generateMoveFlavor: vi.fn() }))
vi.mock('@/lib/ai/worldRulesGenerator', () => ({ generateWorldRules: vi.fn(async () => []), generatedRulesToWorldRules: vi.fn() }))
vi.mock('../../worldIdentity', async (original) => ({ ...(await original<object>()), settleIdentity: vi.fn() }))
vi.mock('../../worldExtrasBackfill', () => ({ fillWorldExtras: vi.fn() }))
vi.mock('../../worldMap/chart', () => ({ chartWorld: vi.fn() }))
vi.mock('../../campaignHeroImage', () => ({ generateCampaignHeroImage: vi.fn() }))
vi.mock('../../portraits', () => ({ claimPortrait: vi.fn(async () => true), generatePortrait: vi.fn() }))
vi.mock('@/lib/ai/npcVoices', () => ({ giveVoices: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { giveVoices } from '@/lib/ai/npcVoices'
import { generateMoveFlavor } from '@/lib/ai/moveFlavor'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { reseedWorldFromLore } from '@/lib/lore/reseedWorld'
import { generateCampaignHeroImage } from '../../campaignHeroImage'
import { playStyleFor } from '../../playStyles'
import { generatePortrait } from '../../portraits'
import { settleIdentity } from '../../worldIdentity'
import { fillWorldExtras } from '../../worldExtrasBackfill'
import { chartWorld } from '../../worldMap/chart'
import { processWorldUpdate, startWorldUpdate, worldUpdateView } from '../queue'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('updating a world (real database)', () => {
  let campaignId: string
  let userId: string
  const nothingAdded = { factionsAdded: [], npcsAdded: [], locationsAdded: [], capabilitiesAdded: [], frontsAdded: [] }
  const jobId = async () => (await prisma.worldUpdateJob.findFirstOrThrow({ where: { campaignId }, orderBy: { createdAt: 'desc' } })).id
  const kicks = () => vi.mocked(kickInternalWorker).mock.calls.filter(([path]) => path.includes('world-update')).length
  /** Run the worker until it finishes or has to wait for something. */
  const work = async () => {
    const id = await jobId()
    for (let i = 0; i < 20; i++) {
      const kicked = kicks()
      const how = await processWorldUpdate(id)
      if (how !== 'continued' && kicks() === kicked) return how
    }
    throw new Error('never settled')
  }
  const steps = async () => Object.fromEntries((await worldUpdateView(campaignId)).job!.steps.map((s) => [s.key, s]))

  beforeEach(async () => {
    vi.clearAllMocks()
    userId = (await prisma.user.create({ data: { email: `update-${Date.now()}-${Math.random()}@test.example`, password: 'x' } })).id
    campaignId = (await prisma.campaign.create({ data: { title: 'Old World', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId } })
    await prisma.loreImportJob.create({ data: { campaignId, sourceType: 'WIKI', sourceUrl: 'https://w.example', status: 'COMPLETED', entriesCreated: 5 } })
    await prisma.location.create({ data: { campaignId, name: 'Mill' } })
    await prisma.nPC.create({ data: { campaignId, name: 'Vane', importance: 4, isDiscovered: true } })
    vi.mocked(reseedWorldFromLore).mockResolvedValue({ ok: true, summary: { ...nothingAdded, factionsAdded: ['A', 'B'] } } as any)
    vi.mocked(generateMoveFlavor).mockImplementation(async (_t, _d, _u, _s, _l, moves) =>
      moves!.map((m) => ({ baseMoveKey: m.key, name: m.name, trigger: 't', description: 'd', outcomes: { strongHit: 's', weakHit: 'w', miss: 'm' } })))
    vi.mocked(fillWorldExtras).mockImplementation(async () => {
      await prisma.campaignArchetype.create({ data: { campaignId, name: 'Smith', description: 'd', originFamiliarity: 'NATIVE' } as any })
      return { status: 'filled', archetypesCreated: 1, corruptionThemeSet: false, corruptionThemeName: null, advancementTrackSet: false } as any
    })
    vi.mocked(settleIdentity).mockImplementation(async () => {
      await prisma.campaign.update({ where: { id: campaignId }, data: { statLabels: { hard: { label: 'Power', from: 'Attributes' } } } })
      return { attributes: ['Power', 'Speed'], fromLore: true, abilities: { added: ['A'], renamed: [['Cantrips', 'Spell Aptitude']], dropped: [] }, failed: false }
    })
    vi.mocked(chartWorld).mockImplementation(async () => {
      await prisma.campaign.update({ where: { id: campaignId }, data: { mapSeas: [] } })
      return { placed: 1, added: [], fromWikiMap: 0 }
    })
    vi.mocked(giveVoices).mockImplementation(async () => {
      const { count } = await prisma.nPC.updateMany({ where: { campaignId, voice: null }, data: { voice: 'Clipped.' } })
      return { asked: count, answered: count }
    })
    vi.mocked(generateCampaignHeroImage).mockImplementation(async () => {
      await prisma.campaign.update({ where: { id: campaignId }, data: { heroImageStatus: 'READY', heroImageUrl: 'https://x.example/b.png' } })
    })
    vi.mocked(generatePortrait).mockImplementation(async (_kind, id) => {
      await prisma.nPC.update({ where: { id }, data: { portraitStatus: 'READY', portraitUrl: 'https://x.example/p.png' } })
      return 'painted'
    })
  })
  afterEach(async () => {
    await prisma.campaign.deleteMany({ where: { id: campaignId } })
    await prisma.user.deleteMany({ where: { id: userId } })
  })
  afterAll(() => prisma.$disconnect())

  /** Stand in for the lore worker. */
  const finishImport = (data: object) => prisma.loreImportJob.updateMany({ where: { campaignId, status: 'PENDING' }, data })

  it('does everything an old world lacks, waiting for the wiki, and then has nothing left to do', async () => {
    const before = await worldUpdateView(campaignId)
    expect(before).toMatchObject({ prompt: true, retry: false, job: null })
    expect(before.missing).toEqual(['lore', 'world', 'identity', 'moves', 'origins', 'map', 'voices', 'banner', 'portraits'])

    expect(await startWorldUpdate(campaignId, userId)).toBe('started')
    expect(await startWorldUpdate(campaignId, userId)).toBe('running')
    expect(await work()).toBe('waiting')
    expect(reseedWorldFromLore).not.toHaveBeenCalled()

    // The pages a world stands on are in; the rest of the wiki is still coming.
    await finishImport({ pagesFound: 900, pagesDone: 240, essentialPages: 200, attempts: 1 })
    expect(await work()).toBe('completed')
    expect(reseedWorldFromLore).toHaveBeenCalledWith(campaignId, { additive: true })
    expect(chartWorld).toHaveBeenCalledWith(campaignId, 'redraw')
    const done = await steps()
    expect(Object.values(done).every((s) => s.state === 'done')).toBe(true)
    expect(done.world.note).toBe('Added 2 factions.')
    expect(done.identity.note).toBe('Attributes, from the wiki: Power, Speed. Cantrips is now Spell Aptitude. Added 1 ability.')
    expect(done.portraits.note).toBe('Painted 1.')
    expect(await prisma.move.count({ where: { campaignId } })).toBe(playStyleFor(null as any).moves.length)

    // Themes this universe has no use for are not asked about for ever.
    expect(await worldUpdateView(campaignId)).toMatchObject({ missing: [], prompt: false, retry: false })
    expect(await startWorldUpdate(campaignId, userId)).toBe('nothing')
    expect(await prisma.notification.findMany({ where: { userId } })).toMatchObject([{ title: 'Your world is up to date', campaignId }])
  })

  it('goes on past what fails, says what and why, and retries only that', async () => {
    vi.mocked(chartWorld).mockResolvedValueOnce(null)
    vi.mocked(generatePortrait).mockImplementationOnce(async (_kind, id) => {
      await prisma.nPC.update({ where: { id }, data: { portraitStatus: 'FAILED' } })
      return 'failed'
    })
    await startWorldUpdate(campaignId, userId)
    await work()
    await finishImport({ status: 'COMPLETED', pagesFound: 3, pagesDone: 3, essentialPages: 3 })
    expect(await work()).toBe('completed')

    const went = await steps()
    expect(went.map).toMatchObject({ state: 'failed', again: true })
    expect(went.portraits).toMatchObject({ state: 'failed', note: '1 did not come out.', again: true })
    expect(went.voices.state).toBe('done')
    expect(await worldUpdateView(campaignId)).toMatchObject({ prompt: true, retry: true })
    const [told] = await prisma.notification.findMany({ where: { userId } })
    expect(told.title).toBe('Part of your world update did not work')
    expect(told.message).toContain('You can try again')

    vi.mocked(reseedWorldFromLore).mockClear()
    expect(await startWorldUpdate(campaignId, userId, true)).toBe('started')
    expect(Object.keys(await steps())).toEqual(['map', 'portraits'])
    expect(await work()).toBe('completed')
    expect(reseedWorldFromLore).not.toHaveBeenCalled()
    expect(await worldUpdateView(campaignId)).toMatchObject({ missing: [], retry: false })
  })

  it('does not offer to retry a wiki that is no longer there, and builds from the lore it has', async () => {
    await startWorldUpdate(campaignId, userId)
    await work()
    await finishImport({ status: 'FAILED', lastError: 'That URL does not look like a MediaWiki-based wiki (no api.php found)' })
    expect(await work()).toBe('completed')
    expect((await steps()).lore).toMatchObject({ state: 'failed', again: false })
    expect(reseedWorldFromLore).toHaveBeenCalled()
    expect(await worldUpdateView(campaignId)).toMatchObject({ missing: [], retry: false })
  })

  it('offers what was left when an update dies part way', async () => {
    await startWorldUpdate(campaignId, userId)
    await prisma.worldUpdateJob.update({ where: { id: await jobId() }, data: { status: 'FAILED' } })
    expect(await worldUpdateView(campaignId)).toMatchObject({ retry: true, job: { live: false } })
    expect((await steps()).voices).toMatchObject({ state: 'failed', again: true })
  })

  it('waits for a world that is still being built', async () => {
    await prisma.campaign.update({ where: { id: campaignId }, data: { pendingWorldSeed: true } })
    expect(await startWorldUpdate(campaignId, userId)).toBe('seeding')
  })
})
