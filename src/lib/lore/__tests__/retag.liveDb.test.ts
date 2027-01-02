// Importing a wiki again after imports learned to sort it, against real
// Postgres: pages already held are marked where they stand. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run retag.liveDb

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

// The import path now resolves the wiki host before talking to it. This
// test's wiki is `w.example`, which does not exist in DNS, so the lookup
// is stubbed to a public address — the same stand-in the mocked lore
// import tests use.
vi.mock('node:dns/promises', () => ({
  default: { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) },
}))
vi.mock('../essentials', async (original) => ({ ...(await original<object>()), planEssentials: vi.fn() }))
vi.mock('../mediaWikiClient', async (original) => ({
  ...(await original<object>()),
  detectApiBase: vi.fn(async () => 'https://w.example/api.php'),
  listAllPages: vi.fn(),
  fetchExtracts: vi.fn(async () => new Map()),
  fetchPageViaParse: vi.fn(async () => null),
}))

import { prisma } from '@/lib/prisma'
import { planEssentials } from '../essentials'
import { runLoreImport } from '../loreImportService'
import { listAllPages } from '../mediaWikiClient'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('importing a wiki again (real database)', () => {
  let campaignId: string
  beforeEach(async () => { campaignId = (await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id })
  afterEach(async () => { await prisma.campaign.deleteMany({ where: { id: campaignId } }) })
  afterAll(() => prisma.$disconnect())

  it('marks the essential pages it already holds and plans only the new ones', async () => {
    const old = await prisma.loreImportJob.create({ data: { campaignId, sourceType: 'WIKI', sourceUrl: 'https://w.example', status: 'COMPLETED' } })
    const page = (title: string, of: string) => prisma.loreEntry.create({
      data: { campaignId, jobId: old.id, title, content: title, contentHash: title, sourceUrl: `https://w.example/wiki/${of}` },
    })
    await page('Valehold (part 1)', 'Valehold')
    await page('Valehold (part 2)', 'Valehold')
    await page('Some Song', 'Some_Song')
    const titles = ['Some Song', 'Valehold', 'High Pass']
    vi.mocked(listAllPages).mockResolvedValue(titles.map((title, i) => ({ title, pageid: i })) as any)
    vi.mocked(planEssentials).mockResolvedValue({ order: ['Valehold', 'High Pass', 'Some Song'], kinds: { Valehold: 'place', 'High Pass': 'place' } } as any)

    const again = await prisma.loreImportJob.create({ data: { campaignId, sourceType: 'WIKI', sourceUrl: 'https://w.example', status: 'RUNNING' } })
    await runLoreImport(again)

    const held = await prisma.loreEntry.findMany({ where: { campaignId }, orderBy: { title: 'asc' }, select: { title: true, tags: true } })
    expect(held).toEqual([
      { title: 'Some Song', tags: [] },
      { title: 'Valehold (part 1)', tags: ['place', 'lead'] },
      { title: 'Valehold (part 2)', tags: ['place'] },
    ])
    expect((await prisma.loreImportJob.findUniqueOrThrow({ where: { id: again.id } })).plannedPages).toEqual(['High Pass'])
  })
})
