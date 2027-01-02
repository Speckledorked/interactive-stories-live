// src/lib/realtime/__tests__/pusher-server.test.ts
//
// The visibility guard on note broadcasts is a security boundary, not a
// filter: `campaign-${id}` goes to every member, so a PRIVATE note reaching
// it is a leak. It had no test because it had no caller.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { RealtimeNoteUpdate } from '../pusher-client'

const trigger = vi.fn(async () => ({}))
vi.mock('pusher', () => ({
  default: class {
    trigger = trigger
  },
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { campaignMembership: { findMany: vi.fn() } },
}))

import { prisma } from '@/lib/prisma'
import { triggerNoteUpdate, broadcastNoteUpdate, PusherServer } from '../pusher-server'

const note = (over: Partial<RealtimeNoteUpdate> = {}): RealtimeNoteUpdate => ({
  id: 'note1',
  title: 'The Rookery',
  content: 'Third floor is watched.',
  visibility: 'SHARED',
  authorId: 'user1',
  campaignId: 'camp1',
  action: 'created',
  author: { id: 'user1', name: 'Gale' },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  process.env.PUSHER_APP_ID = 'id'
  process.env.NEXT_PUBLIC_PUSHER_KEY = 'key'
  process.env.PUSHER_SECRET = 'secret'
  process.env.NEXT_PUBLIC_PUSHER_CLUSTER = 'eu'
})

describe('triggerNoteUpdate', () => {
  it('publishes a SHARED note on the campaign channel', async () => {
    await triggerNoteUpdate(note())
    expect(trigger).toHaveBeenCalledWith('private-campaign-camp1', 'note-update', expect.objectContaining({ id: 'note1' }))
  })

  it('publishes a GM note only to campaign hosts, never on the campaign channel', async () => {
    vi.mocked(prisma.campaignMembership.findMany).mockResolvedValue([{ userId: 'host1' }, { userId: 'host2' }] as never)
    await triggerNoteUpdate(note({ visibility: 'GM' }))
    expect(trigger).toHaveBeenCalledWith('private-user-host1', 'note-update', expect.objectContaining({ id: 'note1', visibility: 'GM' }))
    expect(trigger).toHaveBeenCalledWith('private-user-host2', 'note-update', expect.objectContaining({ id: 'note1', visibility: 'GM' }))
    expect(trigger).not.toHaveBeenCalledWith('private-campaign-camp1', 'note-update', expect.anything())
  })

  it('never publishes a PRIVATE note', async () => {
    // The leak this exists to prevent. Every member is on this channel.
    await triggerNoteUpdate(note({ visibility: 'PRIVATE' }))
    expect(trigger).not.toHaveBeenCalled()
  })

  it('does nothing at all when Pusher is unconfigured', async () => {
    delete process.env.PUSHER_SECRET
    await expect(triggerNoteUpdate(note())).resolves.toBeUndefined()
    expect(trigger).not.toHaveBeenCalled()
  })
})

describe('PusherServer — env var unification', () => {
  // The bug this guards against: the client MUST already have
  // NEXT_PUBLIC_PUSHER_KEY/NEXT_PUBLIC_PUSHER_CLUSTER set to work at all
  // (lib/pusher.ts's getPusherClient reads exactly those), so requiring a
  // second, differently-named pair server-side (the old PUSHER_KEY/
  // PUSHER_CLUSTER) meant a deploy could configure the client-visible
  // vars, see subscriptions "work," and still have every server-side
  // trigger() silently no-op because the other pair was never set.
  it('is configured by the same NEXT_PUBLIC_-prefixed vars the client needs, not a separate pair', () => {
    expect(PusherServer()).not.toBeNull()
  })

  it('is NOT configured by the old non-prefixed PUSHER_KEY/PUSHER_CLUSTER alone', () => {
    delete process.env.NEXT_PUBLIC_PUSHER_KEY
    delete process.env.NEXT_PUBLIC_PUSHER_CLUSTER
    process.env.PUSHER_KEY = 'key'
    process.env.PUSHER_CLUSTER = 'eu'
    expect(PusherServer()).toBeNull()
  })

  it('returns null when unconfigured entirely', () => {
    delete process.env.PUSHER_APP_ID
    delete process.env.NEXT_PUBLIC_PUSHER_KEY
    delete process.env.PUSHER_SECRET
    delete process.env.NEXT_PUBLIC_PUSHER_CLUSTER
    expect(PusherServer()).toBeNull()
  })
})

describe('broadcastNoteUpdate', () => {
  it('swallows a realtime failure rather than failing the note write', async () => {
    // A note must save whether or not the socket layer is healthy — the
    // same contract notifyNoteShared follows on these routes.
    trigger.mockRejectedValueOnce(new Error('pusher down'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(() => broadcastNoteUpdate(note())).not.toThrow()
    await new Promise(r => setImmediate(r))

    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })
})
