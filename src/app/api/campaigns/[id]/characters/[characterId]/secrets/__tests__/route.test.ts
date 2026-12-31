import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/secrets', () => ({ secretsForPlayer: vi.fn(async () => ({ mine: [], known: [], suspected: [] })) }))
vi.mock('@/lib/game/lies', () => ({ liesCaughtBy: vi.fn(async () => [{ id: 'l1', liar: 'Rusk', claim: 'I was in the chapel.', how: null }]) }))
vi.mock('@/lib/game/leverage', () => ({ holdsForPlayer: vi.fn(async () => []) }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    character: { findUnique: vi.fn() },
    worldMeta: { findUnique: vi.fn() },
    secret: { count: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  },
}))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { secretsForPlayer } from '@/lib/game/secrets'
import { GET, POST, DELETE } from '../route'

const db = prisma as any
const context = { params: { id: 'camp1', characterId: 'char1' } }
const request = (method = 'GET', body?: unknown, query = '') =>
  new NextRequest(`http://localhost/api/campaigns/camp1/characters/char1/secrets${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'owner' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  db.character.findUnique.mockResolvedValue({ id: 'char1', userId: 'owner', campaignId: 'camp1' })
  db.worldMeta.findUnique.mockResolvedValue({ simulationTurn: 7 })
  db.secret.count.mockResolvedValue(0)
  db.secret.deleteMany.mockResolvedValue({ count: 1 })
})

describe('who may look', () => {
  it('turns away strangers, other players and other campaigns', async () => {
    ;(getUser as any).mockResolvedValueOnce(null)
    expect((await GET(request(), context)).status).toBe(401)
    ;(getCampaignMembership as any).mockResolvedValueOnce(null)
    expect((await GET(request(), context)).status).toBe(403)
    db.character.findUnique.mockResolvedValueOnce({ id: 'char1', userId: 'owner', campaignId: 'other' })
    expect((await GET(request(), context)).status).toBe(404)
    ;(getUser as any).mockResolvedValueOnce({ userId: 'another-player' })
    expect((await GET(request(), context)).status).toBe(403)
    expect(secretsForPlayer).not.toHaveBeenCalled()
  })

  it('lets an admin look but not write', async () => {
    ;(getUser as any).mockResolvedValue({ userId: 'admin' })
    ;(getCampaignMembership as any).mockResolvedValue({ role: 'ADMIN' })
    expect(await (await GET(request(), context)).json()).toMatchObject({ mine: [], lies: [{ liar: 'Rusk' }] })
    expect((await POST(request('POST', { text: 'x' }), context)).status).toBe(403)
    expect((await DELETE(request('DELETE', undefined, '?secretId=s1'), context)).status).toBe(403)
  })
})

describe('POST', () => {
  it('saves one line, known only to them', async () => {
    const response = await POST(request('POST', { text: '  Deserted\n the   Third Legion ', trueIdentity: 'Aldric Vane' }), context)
    expect(response.status).toBe(201)
    expect(db.secret.create).toHaveBeenCalledWith({
      data: {
        campaignId: 'camp1', characterId: 'char1', content: 'Deserted the Third Legion', trueIdentity: 'Aldric Vane', turnCreated: 7,
        knowers: { create: { characterId: 'char1', subjectAware: true, turnLearned: 7 } },
      },
    })
  })

  it('refuses an empty, overlong or sixth secret', async () => {
    expect((await POST(request('POST', { text: '  ' }), context)).status).toBe(400)
    expect((await POST(request('POST', { text: 'x'.repeat(301) }), context)).status).toBe(400)
    expect((await POST(request('POST', { text: 'x', trueIdentity: 'y'.repeat(121) }), context)).status).toBe(400)
    db.secret.count.mockResolvedValue(5)
    expect((await POST(request('POST', { text: 'x' }), context)).status).toBe(409)
    expect(db.secret.create).not.toHaveBeenCalled()
  })
})

describe('DELETE', () => {
  it('takes back only their own, and only while they have told nobody', async () => {
    expect((await DELETE(request('DELETE', undefined, '?secretId=s1'), context)).status).toBe(200)
    expect(db.secret.deleteMany.mock.calls[0][0].where).toMatchObject({ id: 's1', characterId: 'char1', exposedTurn: null })
    db.secret.deleteMany.mockResolvedValue({ count: 0 })
    expect((await DELETE(request('DELETE', undefined, '?secretId=s1'), context)).status).toBe(409)
    expect((await DELETE(request('DELETE'), context)).status).toBe(400)
  })
})
