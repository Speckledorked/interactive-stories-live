import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ requireAuth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: vi.fn(), update: vi.fn() } } }))

import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { RELEASE_NOTES } from '@/lib/releases/releaseNotes'
import { GET, POST } from '../route'

const db = prisma as any
const id = (n: number) => RELEASE_NOTES[n].id
const user = (over = {}) => db.user.findUnique.mockResolvedValue({ lastUpdateSeen: null, orientationSeenAt: new Date(), createdAt: new Date('2020-01-01'), ...over })
const get = async () => (await GET(new NextRequest('http://localhost/api/user/updates'))).json()
const post = (seen: unknown) => POST(new NextRequest('http://localhost/api/user/updates', { method: 'POST', body: JSON.stringify({ seen }) }))

beforeEach(() => {
  vi.clearAllMocks()
  ;(requireAuth as any).mockResolvedValue({ userId: 'u1' })
})

describe('GET', () => {
  it('gives only what is newer than the last one they saw', async () => {
    user({ lastUpdateSeen: id(2) })
    const { notes, more } = await get()
    expect(notes.map((n: any) => n.id)).toEqual([id(0), id(1)])
    expect(more).toBe(0)
  })

  it('gives the newest few, and counts the rest', async () => {
    user()
    const { notes, more } = await get()
    expect(notes).toHaveLength(4)
    expect(more).toBe(RELEASE_NOTES.length - 4)
  })

  it('has nothing for a new account, or one that is up to date', async () => {
    user({ createdAt: new Date('2999-01-01') })
    expect(await get()).toEqual({ notes: [], more: 0 })
    user({ lastUpdateSeen: id(0) })
    expect(await get()).toEqual({ notes: [], more: 0 })
  })

  it('waits until they have been told what this is', async () => {
    user({ orientationSeenAt: null })
    expect((await get()).later).toBe(true)
  })
})

describe('POST', () => {
  it('remembers the newest one shown, for the signed-in account only', async () => {
    user({ lastUpdateSeen: id(3) })
    expect((await post(id(0))).status).toBe(200)
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { lastUpdateSeen: id(0) } })
  })

  it('never goes back, and refuses an update that does not exist', async () => {
    user({ lastUpdateSeen: id(0) })
    await post(id(3))
    expect((await post('made-up')).status).toBe(400)
    expect(db.user.update).not.toHaveBeenCalled()
  })
})
