// Deleting a character and bringing one back, against real Postgres.
// Opt-in: RUN_DB_TESTS=1

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { KEPT_DAYS, bringBack, deleteCharacter, deletedCharacters, forgetOldDeletions } from '../deletedCharacters'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('a deleted character (real database)', () => {
  let campaignId: string, owner: string, admin: string, stranger: string, characterId: string, locationId: string, factionId: string, sceneId: string
  const person = async (name: string) => (await prisma.user.create({ data: { email: `${name}-${Date.now()}-${Math.random()}@test.example`, password: 'x', name } })).id
  const asOwner = () => ({ userId: owner, runsIt: false })
  const asAdmin = () => ({ userId: admin, runsIt: true })
  const act = (status: string, text: string) => prisma.playerAction.create({ data: { sceneId, userId: owner, characterId, actionText: text, status } })

  beforeEach(async () => {
    ;[owner, admin, stranger] = [await person('Owner'), await person('Host'), await person('Other')]
    campaignId = (await prisma.campaign.create({ data: { title: 'T', aiSystemPrompt: 't', initialWorldSeed: 't' } })).id
    locationId = (await prisma.location.create({ data: { campaignId, name: 'The Ferry' } })).id
    characterId = (await prisma.character.create({
      data: { campaignId, userId: owner, name: 'Kael', locationId, harm: 2, inventory: { items: [{ id: 'r', name: 'Rope "A"', quantity: 2 }] }, resources: { gold: 7 }, stats: { cool: 1 } },
    })).id
    factionId = (await prisma.faction.create({ data: { campaignId, name: 'The Crew', leaderCharacterId: characterId } })).id
    sceneId = (await prisma.scene.create({ data: { campaignId, sceneNumber: 1, sceneIntroText: 'x', status: 'RESOLVED' } })).id
    await prisma.factionStanding.create({ data: { campaignId, characterId, factionId, value: 2 } })
    await prisma.placeKnowledge.create({ data: { campaignId, characterId, locationId, visited: true, shutRoutes: ['r1', 'r2'] } })
  })
  afterEach(async () => {
    await prisma.campaign.deleteMany({ where: { id: campaignId } })
    await prisma.user.deleteMany({ where: { id: { in: [owner, admin, stranger] } } })
  })
  afterAll(() => prisma.$disconnect())

  it('comes back exactly as they were, with what hung on them', async () => {
    await act('resolved', 'I climb')
    await act('pending', 'I wait')
    const before = await prisma.character.findUniqueOrThrow({ where: { id: characterId }, include: { factionStandings: true, placeKnowledge: true } })
    expect(before.placeKnowledge).toHaveLength(1)

    expect(await deleteCharacter(characterId, admin)).toBe(true)
    expect(await prisma.character.count({ where: { campaignId } })).toBe(0)
    expect(await prisma.factionStanding.count({ where: { campaignId } })).toBe(0)
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: factionId } })).leaderCharacterId).toBeNull()

    expect(await bringBack(campaignId, characterId, asOwner())).toBe(true)
    expect(await prisma.character.findUniqueOrThrow({ where: { id: characterId }, include: { factionStandings: true, placeKnowledge: true } })).toEqual(before)
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: factionId } })).leaderCharacterId).toBe(characterId)
    // The one nobody answered stays gone.
    expect((await prisma.playerAction.findMany({ where: { characterId } })).map((a) => a.actionText)).toEqual(['I climb'])
    expect(await deletedCharacters(campaignId, asAdmin())).toEqual([])
    expect(await bringBack(campaignId, characterId, asOwner())).toBe(false)
  })

  it('copes with a world that has moved on', async () => {
    await deleteCharacter(characterId, owner)
    const usurper = await prisma.character.create({ data: { campaignId, userId: admin, name: 'Nia' } })
    await prisma.faction.update({ where: { id: factionId }, data: { leaderCharacterId: usurper.id } })
    await prisma.location.delete({ where: { id: locationId } })

    expect(await bringBack(campaignId, characterId, asOwner())).toBe(true)
    const back = await prisma.character.findUniqueOrThrow({ where: { id: characterId }, include: { factionStandings: true } })
    expect(back).toMatchObject({ name: 'Kael', locationId: null, resources: { gold: 7 } })
    expect(back.factionStandings.map((s) => s.factionId)).toEqual([factionId])
    expect((await prisma.faction.findUniqueOrThrow({ where: { id: factionId } })).leaderCharacterId).toBe(usurper.id)

    await deleteCharacter(characterId, owner)
    await prisma.faction.delete({ where: { id: factionId } })
    expect(await bringBack(campaignId, characterId, asOwner())).toBe(true)
    expect(await prisma.factionStanding.count({ where: { characterId } })).toBe(0)
  })

  it('is shown to, and brought back by, only its player and whoever runs the campaign', async () => {
    await deleteCharacter(characterId, admin)
    const other = { userId: stranger, runsIt: false }
    expect(await deletedCharacters(campaignId, other)).toEqual([])
    expect(await bringBack(campaignId, characterId, other)).toBe(false)
    expect(await bringBack('somewhere-else', characterId, asAdmin())).toBe(false)
    expect(await deletedCharacters(campaignId, asOwner())).toMatchObject([{ name: 'Kael', deletedBy: 'Host', mine: true }])
    expect(await deletedCharacters(campaignId, asAdmin())).toMatchObject([{ name: 'Kael', deletedBy: 'you', mine: false }])
  })

  it('is forgotten once its time is up', async () => {
    await deleteCharacter(characterId, owner)
    await prisma.deletedCharacter.update({ where: { id: characterId }, data: { deletedAt: new Date(Date.now() - (KEPT_DAYS + 1) * 86_400_000) } })
    expect(await deletedCharacters(campaignId, asOwner())).toEqual([])
    expect(await bringBack(campaignId, characterId, asOwner())).toBe(false)
    expect(await forgetOldDeletions()).toBeGreaterThanOrEqual(1)
    expect(await prisma.deletedCharacter.count({ where: { id: characterId } })).toBe(0)
  })
})
