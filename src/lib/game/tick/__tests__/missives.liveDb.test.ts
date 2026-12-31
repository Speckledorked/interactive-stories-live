// Letters from a player to the faction they lead, against real Postgres.
// Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run missives.liveDb

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { readLetter, type LetterRead } from '@/lib/ai/missiveReader'
import { buildWorldSummaryForAI } from '@/lib/ai/worldSummary'
import { NotificationService } from '@/lib/notifications/notification-service'
import { factionsLedBy } from '../../factionAccount'
import { openLetters, sendLetter, turnsOnTheRoad, writeLetters } from '../../missives'
import { applyWorldUpdates } from '../../stateUpdater'
import { sceneTurn, simTurn } from '../../turnClock'

vi.mock('@/lib/ai/missiveReader', () => ({ readLetter: vi.fn() }))
const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describe('turnsOnTheRoad', () => {
  const edges = [{ locationAId: 'a', locationBId: 'b', distance: 1 }, { locationAId: 'b', locationBId: 'c', distance: 1.5 }, { locationAId: 'c', locationBId: 'd', distance: 9 }]
  it('is as long as the road, and never no time at all', () => {
    expect([['a', 'a'], ['a', 'b'], ['a', 'c'], ['a', 'd'], ['a', 'nowhere'], [null, 'a']].map(([from, to]) => turnsOnTheRoad(from, to, edges))).toEqual([1, 1, 3, 5, 3, 1])
  })
})

describe('writeLetters', () => {
  it('says where each one has got to', () => {
    const l = { text: 'Hold.', turnDue: 12, turnRead: null, answeredBy: null, answer: null }
    expect(writeLetters([l, { ...l, turnDue: 10 }, { ...l, turnRead: 9, answeredBy: 'Marta', answer: 'We will.' }], 10, 24)).toEqual([
      'Your letter is on the road and should reach them in about 2 days: "Hold."', 'Your letter should be in their hands any time now: "Hold."',
      'You wrote: "Hold."', 'Marta wrote back: "We will."',
    ])
  })
})

describeIfDb('a letter to your faction (real database)', () => {
  const campaigns: string[] = []
  let userId: string
  const told = vi.spyOn(NotificationService, 'createNotification')
  const reads = (read: Partial<LetterRead> | null) => vi.mocked(readLetter).mockResolvedValueOnce(read && { orders: {}, reader: 'Marta', answer: 'As you wish.', ...read })

  beforeAll(async () => { userId = (await prisma.user.create({ data: { email: `letters-${Date.now()}@test.invalid`, password: 'x' } })).id })
  beforeEach(() => { told.mockReset(); told.mockResolvedValue({} as any); vi.mocked(readLetter).mockReset() })
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: campaigns } } })
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  /** Arden leads Vale from Farport, two turns' ride from Valehold. */
  async function world() {
    const { id: campaignId } = await prisma.campaign.create({ data: { title: 'Letters Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })
    campaigns.push(campaignId)
    await prisma.worldMeta.create({ data: { campaignId, simulationTurn: 10 } })
    const place = async (name: string, ownerFactionId?: string) => (await prisma.location.create({ data: { campaignId, name, ownerFactionId, isDiscovered: true, population: 100 } })).id
    const far = await place('Farport')
    const arden = await prisma.character.create({ data: { campaignId, userId, name: 'Arden', stats: {}, locationId: far } })
    const faction = (name: string, data: object = {}) => prisma.faction.create({ data: { campaignId, name, isDiscovered: true, military: 70, resources: 60, ...data } })
    const [vale, ash] = [await faction('Vale', { leaderCharacterId: arden.id }), await faction('Ash')]
    const [hold, gate] = [await place('Valehold', vale.id), await place('Gate', ash.id)]
    await prisma.placeKnowledge.create({ data: { campaignId, characterId: arden.id, locationId: gate, asOfTurn: 9, ownerFactionId: ash.id } })
    const [a, b] = [far, hold].sort()
    await prisma.locationAdjacency.create({ data: { campaignId, locationAId: a, locationBId: b, distance: 2 } })
    await prisma.nPC.create({ data: { campaignId, name: 'Marta', factionId: vale.id, goals: 'a farmer', voice: 'Counts everything in loaves.', disposition: { loyalty: 60, ambition: 40, selfPreservation: 50 } } })
    return {
      campaignId, arden, vale, send: (text: string) => sendLetter(arden, vale.id, text),
      letters: () => prisma.factionMissive.findMany({ where: { campaignId }, orderBy: { createdAt: 'asc' } }),
      laws: async () => (await prisma.factionLaw.findMany({ where: { factionId: vale.id, turnRepealed: null } })).map((l) => l.kind),
      inPerson: (changes: object) => applyWorldUpdates(
        campaignId, { scene_text: '', world_updates: { faction_changes: [{ faction_name_or_id: 'Vale', changes }] } } as any, sceneTurn(1), true, undefined, [], [arden.id]),
    }
  }

  it('takes the road\'s time, is carried out when opened, and is answered', async () => {
    const w = await world()
    await w.send('Halve the dues and take the Gate.')
    expect((await w.letters())[0]).toMatchObject({ turnSent: 10, turnDue: 12 })
    await openLetters(w.campaignId, simTurn(11))
    expect(readLetter).not.toHaveBeenCalled()
    expect((await buildWorldSummaryForAI(w.campaignId, [w.arden.id])).worldSummary.factions.find((f: { name: string }) => f.name === 'Vale')?.letters).toEqual(['on the road, unread: "Halve the dues and take the Gate."'])

    reads({ orders: { goal: 'EXPAND', law_changes: [{ law: 'LIGHT_DUES', change: 'ENACT' }], war_order: { action: 'DECLARE_WAR', place: 'Gate' } }, answer: 'Half a loaf it is.' })
    await openLetters(w.campaignId, simTurn(12))
    expect(vi.mocked(readLetter).mock.calls[0][1]).toMatchObject({ leader: 'Arden', since: [], people: [{ name: 'Marta', about: expect.stringContaining('loaves') }] })
    expect(await w.laws()).toEqual(['LIGHT_DUES'])
    expect(await prisma.war.count({ where: { campaignId: w.campaignId, attackerFactionId: w.vale.id } })).toBe(1)
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: w.vale.id } })).goal).toBe('EXPAND')
    expect(told.mock.calls.map(([n]) => [n.title, n.message])).toContainEqual(['Marta has answered your letter', 'Half a loaf it is.'])
    expect((await factionsLedBy(w.arden.id))[0].parts.find((p) => p.heading === 'Letters')?.lines).toEqual(['You wrote: "Halve the dues and take the Gate."', 'Marta wrote back: "Half a loaf it is."'])
    const known = await prisma.eventWitness.count({ where: { characterId: w.arden.id } })
    expect(known).toBeGreaterThan(0)

    await openLetters(w.campaignId, simTurn(13))
    expect(readLetter).toHaveBeenCalledTimes(1)
  })

  it('hears what was ordered in person since, but not what another letter ordered', async () => {
    const w = await world()
    await w.send('Call the levy.')
    await w.send('And close the borders.')
    await w.inPerson({ law_changes: [{ law: 'OPEN_COUNCIL', change: 'ENACT' }] })
    reads({ orders: { law_changes: [{ law: 'CALL_TO_ARMS', change: 'ENACT' }] } })
    reads({ orders: { law_changes: [{ law: 'CALL_TO_ARMS', change: 'ENACT' }] } })
    await openLetters(w.campaignId, simTurn(12))
    const since = vi.mocked(readLetter).mock.calls.map(([, l]) => l.since)
    expect(since).toEqual([[expect.stringMatching(/council/i)], [expect.stringMatching(/council/i)]])
    // The second asked for a law already standing, and says it could not be done.
    expect((await w.letters())[1].answer).toMatch(/^As you wish\.\n\nOne thing could not be done\./)
  })

  it('can be called back in person, and runs out of riders', async () => {
    const w = await world()
    for (const text of ['One', 'Two', 'Three']) await w.send(text)
    await expect(w.send('Four')).rejects.toThrow('riders')
    await w.inPerson({ letters_recalled: true })
    await openLetters(w.campaignId, simTurn(15))
    expect(readLetter).not.toHaveBeenCalled()
    expect((await w.letters()).every((l) => l.answer?.includes('called it back'))).toBe(true)
  })

  it('waits when it cannot be read, and not for ever', async () => {
    const w = await world()
    await w.send('Hold.')
    vi.mocked(readLetter).mockResolvedValue(null)
    await openLetters(w.campaignId, simTurn(12))
    expect((await w.letters())[0].turnRead).toBeNull()
    await openLetters(w.campaignId, simTurn(16))
    expect((await w.letters())[0]).toMatchObject({ turnRead: 16, answeredBy: null, answer: expect.stringContaining('spoiled') })
  })

  it('comes to nothing for somebody who no longer leads, even while it is being read', async () => {
    const w = await world()
    await w.send('Halve the dues.')
    vi.mocked(readLetter).mockImplementationOnce(async () => {
      await prisma.faction.update({ where: { id: w.vale.id }, data: { leaderCharacterId: null } })
      return { orders: { law_changes: [{ law: 'LIGHT_DUES', change: 'ENACT' }] }, reader: 'Marta', answer: 'Yes.' }
    })
    await openLetters(w.campaignId, simTurn(12))
    expect(await w.laws()).toEqual([])
    await openLetters(w.campaignId, simTurn(13))
    expect((await w.letters())[0].answer).toContain('no longer answers to you')
    await expect(w.send('Anybody?')).rejects.toThrow('no longer answers')
  })
})
