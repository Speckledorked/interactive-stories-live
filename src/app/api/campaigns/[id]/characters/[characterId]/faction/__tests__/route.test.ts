import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/tick/worldEventLog', () => ({ persistWorldEvents: vi.fn(async () => ({ count: 1, events: [{ id: 'e1', significant: true }] })) }))
vi.mock('@/lib/game/rule', async (original) => ({
  ...(await original<typeof import('@/lib/game/rule')>()),
  ruleSheet: vi.fn(async (_db, id, yours) => ({ faction: { id }, yours })),
  changeLaw: vi.fn(async () => [{ entityType: 'FACTION', field: 'lawEnacted', reason: 'A new law', significant: true }]),
  answerMatter: vi.fn(async () => []),
}))
vi.mock('@/lib/prisma', () => {
  const prisma: any = {
    character: { findUnique: vi.fn() },
    worldMeta: { findUnique: vi.fn(async () => ({ simulationTurn: 7 })) },
    faction: { findMany: vi.fn(async () => [{ id: 'f1' }]), findFirst: vi.fn(), update: vi.fn() },
    eventWitness: { createMany: vi.fn() },
    $queryRaw: vi.fn(),
  }
  prisma.$transaction = vi.fn(async (work: any) => work(prisma))
  return { prisma }
})

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { RuleError, answerMatter, changeLaw } from '@/lib/game/rule'
import { persistWorldEvents } from '@/lib/game/tick/worldEventLog'
import { GET, POST } from '../route'

const db = prisma as any
const context = { params: { id: 'camp1', characterId: 'char1' } }
const get = () => GET(new NextRequest('http://localhost/x'), context)
const post = (body: unknown) => POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), context)
const faction = { id: 'f1', name: 'House Vale', goal: 'DEFEND', matters: [{ id: 'm1' }] }

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'owner' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  db.character.findUnique.mockResolvedValue({ id: 'char1', name: 'Arden', userId: 'owner', campaignId: 'camp1' })
  db.faction.findFirst.mockResolvedValue(faction)
})

describe('who may look and who may decide', () => {
  it('turns away strangers, other players and other campaigns', async () => {
    ;(getUser as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    ;(getCampaignMembership as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(403)
    db.character.findUnique.mockResolvedValueOnce({ id: 'char1', userId: 'owner', campaignId: 'other' })
    expect((await get()).status).toBe(404)
    ;(getUser as any).mockResolvedValueOnce({ userId: 'another-player' })
    expect((await get()).status).toBe(403)
  })

  it('lets an admin look but not decide', async () => {
    ;(getUser as any).mockResolvedValue({ userId: 'admin' })
    ;(getCampaignMembership as any).mockResolvedValue({ role: 'ADMIN' })
    expect(await (await get()).json()).toEqual({ factions: [{ faction: { id: 'f1' }, yours: false }] })
    expect((await post({ factionId: 'f1', goal: 'EXPAND' })).status).toBe(403)
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})

describe('deciding', () => {
  it('takes exactly one real decision at a time', async () => {
    for (const body of [
      {}, { factionId: 'f1' }, { factionId: 'f1', goal: 'WIN' }, { factionId: 'f1', law: 'toString', enact: true },
      { factionId: 'f1', law: 'HEAVY_DUES' }, { factionId: 'f1', matterId: 'm1', answer: 'constructor' }, { goal: 'EXPAND' },
      { factionId: 'f1', goal: 'EXPAND', law: 'HEAVY_DUES', enact: true },
    ]) expect((await post(body)).status, JSON.stringify(body)).toBe(400)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('changes a law, and the character knows they did it', async () => {
    const response = await post({ factionId: 'f1', law: 'HEAVY_DUES', enact: true })
    expect(await response.json()).toMatchObject({ factions: [{ yours: true }], news: ['A new law'] })
    expect(changeLaw).toHaveBeenCalledWith(expect.objectContaining({ turn: 7 }), faction, 'HEAVY_DUES', true)
    expect(persistWorldEvents).toHaveBeenCalledWith('camp1', 7, [expect.objectContaining({ origin: 'sceneResolution' })])
    expect(db.eventWitness.createMany.mock.calls[0][0].data).toMatchObject([{ worldEventId: 'e1', characterId: 'char1', grade: 'WITNESSED' }])
  })

  it('answers only what is still open, and passes a refusal on', async () => {
    await post({ factionId: 'f1', matterId: 'm1', answer: 'GRANT' })
    expect(answerMatter).toHaveBeenCalledWith(expect.anything(), faction, faction.matters[0], 'GRANT')
    expect((await post({ factionId: 'f1', matterId: 'old', answer: 'GRANT' })).status).toBe(409)
    ;(changeLaw as any).mockRejectedValueOnce(new RuleError('Too soon'))
    const refused = await post({ factionId: 'f1', law: 'HEAVY_DUES', enact: false })
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'Too soon' }])
  })

  it('sets a direction, and only for a faction they lead', async () => {
    await post({ factionId: 'f1', goal: 'EXPAND' })
    expect(db.faction.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { goal: 'EXPAND' } })
    expect(db.faction.findFirst.mock.calls[0][0].where).toMatchObject({ campaignId: 'camp1', leaderCharacterId: 'char1' })
    db.faction.findFirst.mockResolvedValueOnce(null)
    expect((await post({ factionId: 'f2', goal: 'EXPAND' })).status).toBe(409)
  })
})
