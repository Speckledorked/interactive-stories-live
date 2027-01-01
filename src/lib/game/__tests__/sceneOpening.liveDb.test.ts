// Where a scene puts people and who walks into one, against a real database.
//
//   RUN_DB_TESTS=1 npx vitest run sceneOpening.liveDb

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

vi.mock('@/lib/game/resolutionQueue', () => ({ enqueueSceneResolution: vi.fn() }))

import { enqueueSceneResolution } from '@/lib/game/resolutionQueue'
import { advanceWhenAllHaveActed } from '../actionSubmission'
import { arrivals, freeToBegin, newToTheParty, standWhereItOpens } from '../sceneOpening'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute))

describeIfDb('opening a scene — real database', () => {
  const prisma = new PrismaClient()
  const made: { campaigns: string[]; users: string[] } = { campaigns: [], users: [] }
  let campaignId: string, docks: string, mill: string
  let n = 0

  const place = async (name: string) => (await prisma.location.create({ data: { campaignId, name, isDiscovered: true } })).id
  const person = async (name: string, joinedAt: Date, locationId?: string, currentLocation?: string) => {
    const user = await prisma.user.create({ data: { email: `${name}-${Date.now()}-${Math.random()}@example.com` } })
    made.users.push(user.id)
    await prisma.campaignMembership.create({ data: { userId: user.id, campaignId, joinedAt } })
    return prisma.character.create({ data: { campaignId, userId: user.id, name, createdAt: joinedAt, locationId, currentLocation } })
  }
  type Person = Awaited<ReturnType<typeof person>>
  const scene = (createdAt: Date, only?: Person[]) => prisma.scene.create({
    data: {
      campaignId, sceneNumber: ++n, sceneIntroText: 'x', status: 'AWAITING_ACTIONS', currentExchange: 0, createdAt,
      ...(only ? { participants: { characterIds: only.map((p) => p.id), userIds: only.map((p) => p.userId), scoped: true } } : {}),
    },
  })
  const act = (sceneId: string, who: Person, createdAt: Date, status: string) =>
    prisma.playerAction.create({ data: { sceneId, userId: who.userId, characterId: who.id, actionText: 'I wait.', exchangeNumber: 0, createdAt, status } })
  const whereIs = async (who: Person) => (await prisma.character.findUniqueOrThrow({ where: { id: who.id } })).currentLocation

  beforeEach(async () => {
    vi.clearAllMocks()
    campaignId = (await prisma.campaign.create({ data: { title: 'Openings', aiSystemPrompt: 't', initialWorldSeed: 't', worldMeta: { create: {} } } })).id
    made.campaigns.push(campaignId)
    docks = await place('The Docks')
    mill = await place('The Mill')
  })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { id: { in: made.campaigns } } })
    await prisma.user.deleteMany({ where: { id: { in: made.users } } })
    await prisma.$disconnect()
  })

  it('puts everybody in it where it opens, and lets them know the place', async () => {
    const ash = await person('Ash', at(0), docks, 'The Docks')
    const bo = await person('Bo', at(0), mill, 'The Mill')
    await standWhereItOpens(campaignId, undefined, { text: 'The Docks reek.', place: 'the docks' })
    expect([await whereIs(ash), await whereIs(bo)]).toEqual(['The Docks', 'The Docks'])
    expect(await prisma.placeKnowledge.count({ where: { characterId: bo.id, locationId: docks, visited: true } })).toBe(1)
  })

  it('moves nobody who is not in it', async () => {
    const ash = await person('Ash', at(0), docks, 'The Docks')
    const bo = await person('Bo', at(0), mill, 'The Mill')
    await scene(at(1), [bo])
    const cast = await freeToBegin(campaignId)
    expect(cast).toEqual([ash.id])
    await standWhereItOpens(campaignId, cast, { text: 'x', place: 'The Old Bridge' })
    expect([await whereIs(ash), await whereIs(bo)]).toEqual(['The Old Bridge', 'The Mill'])
  })

  it('without a place, moves only somebody who is nowhere', async () => {
    const ash = await person('Ash', at(0), docks, 'The Docks')
    const bo = await person('Bo', at(0))
    await standWhereItOpens(campaignId, undefined, { text: 'The Mill turns.', place: null })
    expect([await whereIs(ash), await whereIs(bo)]).toEqual(['The Docks', 'The Mill'])
  })

  it('gives an entrance once, to whoever was not there when it opened', async () => {
    const ash = await person('Ash', at(0), docks, 'The Docks')
    const cy = await person('Cy', at(0))
    const open = await scene(at(5))
    const bo = await person('Bo', at(8), mill, 'The Mill')
    const all = [ash.id, bo.id, cy.id]
    await act(open.id, ash, at(9), 'resolved')
    await act(open.id, bo, at(10), 'pending')
    const aside = await scene(at(6), [cy])
    await act(aside.id, cy, at(7), 'resolved')
    expect((await arrivals(campaignId, open, all)).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'Bo', from: 'The Mill', how: 'new' }, { name: 'Cy', from: null, how: 'elsewhere' },
    ])
    await prisma.playerAction.updateMany({ where: { sceneId: open.id }, data: { status: 'resolved' } })
    await act(open.id, cy, at(11), 'resolved')
    expect(await arrivals(campaignId, open, all)).toEqual([])
  })

  it('knows somebody who left and came back from somebody new', async () => {
    const ash = await person('Ash', at(0))
    const last = await scene(at(1))
    await act(last.id, ash, at(2), 'resolved')
    await prisma.campaignMembership.updateMany({ where: { campaignId, userId: ash.userId }, data: { joinedAt: at(3) } })
    await person('Bo', at(4))
    expect((await newToTheParty(campaignId, last.createdAt)).map((p) => [p.name, p.how]).sort()).toEqual([['Ash', 'back'], ['Bo', 'new']])
  })

  it('does not wait on somebody who is in a scene of their own', async () => {
    const ash = await person('Ash', at(0))
    const bo = await person('Bo', at(0))
    const aside = await scene(at(1), [bo])
    const open = await scene(at(2))
    await act(open.id, ash, at(3), 'pending')
    await advanceWhenAllHaveActed(campaignId, open)
    expect(enqueueSceneResolution).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    await prisma.scene.update({ where: { id: aside.id }, data: { status: 'RESOLVED' } })
    await advanceWhenAllHaveActed(campaignId, await prisma.scene.findUniqueOrThrow({ where: { id: open.id } }))
    expect(enqueueSceneResolution).not.toHaveBeenCalled()
  })
})
