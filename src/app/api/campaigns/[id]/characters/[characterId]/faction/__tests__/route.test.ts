import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/db/campaignAccess', () => ({ getCampaignMembership: vi.fn() }))
vi.mock('@/lib/game/factionAccount', () => ({ factionsLedBy: vi.fn(async () => [{ id: 'f1', name: 'House Vale', parts: [] }]) }))
vi.mock('@/lib/game/missives', () => ({ LONGEST_LETTER: 1200, sendLetter: vi.fn() }))
vi.mock('@/lib/ai/moderation', () => ({ moderatePlayerText: vi.fn() }))
vi.mock('@/lib/rateLimit', async (original) => ({ ...(await original<object>()), checkRateLimit: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { character: { findUnique: vi.fn() }, campaign: { findUnique: vi.fn(async () => ({ contentModerationLevel: 'strict' })) } } }))

import { getUser } from '@/lib/auth'
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma'
import { factionsLedBy } from '@/lib/game/factionAccount'
import { sendLetter } from '@/lib/game/missives'
import { RuleError } from '@/lib/game/rule'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { checkRateLimit } from '@/lib/rateLimit'
import { GET, POST } from '../route'

const db = prisma as any
const get = () => GET(new NextRequest('http://localhost/x'), { params: { id: 'camp1', characterId: 'char1' } })
const write = (body: object) => POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), { params: { id: 'camp1', characterId: 'char1' } })

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'owner' })
  ;(getCampaignMembership as any).mockResolvedValue({ role: 'PLAYER' })
  db.character.findUnique.mockResolvedValue({ id: 'char1', userId: 'owner', campaignId: 'camp1', isAlive: true })
  ;(moderatePlayerText as any).mockResolvedValue({ flagged: false, categories: [] })
  ;(checkRateLimit as any).mockResolvedValue({ allowed: true })
})

describe('who may read how a faction stands', () => {
  it('turns away strangers, other players and other campaigns', async () => {
    ;(getUser as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    ;(getCampaignMembership as any).mockResolvedValueOnce(null)
    expect((await get()).status).toBe(403)
    db.character.findUnique.mockResolvedValueOnce({ id: 'char1', userId: 'owner', campaignId: 'other' })
    expect((await get()).status).toBe(404)
    ;(getUser as any).mockResolvedValueOnce({ userId: 'another-player' })
    expect((await get()).status).toBe(403)
    expect(factionsLedBy).not.toHaveBeenCalled()
  })

  it('shows its player, and an admin', async () => {
    expect(await (await get()).json()).toMatchObject({ yours: true, factions: [{ name: 'House Vale' }] })
    expect(factionsLedBy).toHaveBeenLastCalledWith('char1')
    ;(getUser as any).mockResolvedValue({ userId: 'admin' })
    ;(getCampaignMembership as any).mockResolvedValue({ role: 'ADMIN' })
    expect(await (await get()).json()).toMatchObject({ yours: false, factions: [{ name: 'House Vale' }] })
  })
})

describe('writing to a faction', () => {
  const letter = { factionId: 'f1', text: '  Shut the borders.  ' }

  it('sends what the player wrote, checked at the campaign\'s own level', async () => {
    expect((await write(letter)).status).toBe(200)
    expect(moderatePlayerText).toHaveBeenCalledWith('Shut the borders.', 'strict')
    expect(sendLetter).toHaveBeenCalledWith(expect.objectContaining({ id: 'char1' }), 'f1', 'Shut the borders.')
  })

  it('sends nothing for anybody else, the dead, or a letter nobody could carry', async () => {
    ;(getUser as any).mockResolvedValueOnce({ userId: 'admin' })
    ;(getCampaignMembership as any).mockResolvedValueOnce({ role: 'ADMIN' })
    expect((await write(letter)).status).toBe(403)
    db.character.findUnique.mockResolvedValueOnce({ id: 'char1', userId: 'owner', campaignId: 'camp1', isAlive: false })
    expect((await write(letter)).status).toBe(400)
    for (const body of [{}, { ...letter, text: '   ' }, { ...letter, text: 'a'.repeat(1201) }]) expect((await write(body)).status).toBe(400)
    ;(moderatePlayerText as any).mockResolvedValueOnce({ flagged: true, categories: ['violence'] })
    expect((await write(letter)).status).toBe(400)
    ;(moderatePlayerText as any).mockResolvedValueOnce({ flagged: false, unavailable: true, categories: [] })
    expect((await write(letter)).status).toBe(503)
    ;(checkRateLimit as any).mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 5 })
    expect((await write(letter)).status).toBe(429)
    expect(sendLetter).not.toHaveBeenCalled()
  })

  it('says why when there is no rider left to carry it', async () => {
    ;(sendLetter as any).mockRejectedValueOnce(new RuleError('No riders'))
    const response = await write(letter)
    expect([response.status, (await response.json()).error]).toEqual([409, 'No riders'])
  })
})
