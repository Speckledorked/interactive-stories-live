import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ verifyAuth: vi.fn() }))
vi.mock('@/lib/notifications/notification-service', () => ({
  NotificationService: {
    list: vi.fn(), apply: vi.fn(), getUnreadCount: vi.fn(), broadcastUnread: vi.fn(), createNotification: vi.fn(),
  },
}))

import { verifyAuth } from '@/lib/auth'
import { NotificationService } from '@/lib/notifications/notification-service'
import { GET, PATCH, POST } from '../route'

const service = NotificationService as any
const url = 'http://localhost/api/notifications'
const get = (query = '') => GET(new NextRequest(url + query))
const send = (method: string, body: unknown) => new NextRequest(url, { method, body: JSON.stringify(body) })
const patch = (body: unknown) => PATCH(send('PATCH', body))

beforeEach(() => {
  vi.clearAllMocks()
  ;(verifyAuth as any).mockResolvedValue({ userId: 'user1' })
  service.getUnreadCount.mockResolvedValue(4)
})
afterEach(() => vi.unstubAllEnvs())

it('turns away anyone who is not signed in', async () => {
  ;(verifyAuth as any).mockResolvedValue(null)
  expect((await get()).status).toBe(401)
  expect((await patch({ action: 'read', target: { ids: ['n1'] } })).status).toBe(401)
  expect((await POST(send('POST', {}))).status).toBe(401)
})

describe('GET', () => {
  it('says whether there are older ones, without sending the extra row', async () => {
    service.list.mockResolvedValue(Array.from({ length: 3 }, (_, i) => ({ id: `n${i}` })))
    const body = await (await get('?view=unread&kind=world&limit=2&after=n9')).json()
    expect(service.list).toHaveBeenCalledWith('user1', { view: 'unread', kind: 'world' }, 3, 'n9')
    expect(body).toEqual({ notifications: [{ id: 'n0' }, { id: 'n1' }], hasMore: true, unread: 4 })
  })

  it('shows the inbox when nothing is asked for', async () => {
    service.list.mockResolvedValue([])
    await get()
    expect(service.list).toHaveBeenCalledWith('user1', { view: 'inbox' }, 31, undefined)
  })

  it('refuses a filter that does not exist', async () => {
    expect((await get('?view=secret')).status).toBe(400)
  })
})

describe('PATCH', () => {
  it('acts for the signed-in person and tells their other devices', async () => {
    service.apply.mockResolvedValue(2)
    const response = await patch({ action: 'archive', target: { ids: ['n1', 'n2'] } })
    expect(service.apply).toHaveBeenCalledWith('user1', 'archive', { ids: ['n1', 'n2'] })
    expect(service.broadcastUnread).toHaveBeenCalledWith('user1', 4)
    expect(await response.json()).toEqual({ changed: 2, unread: 4 })
  })

  it.each([
    ['an unknown action', { action: 'burn', target: { ids: ['n1'] } }],
    ['nothing selected', { action: 'delete', target: { ids: [] } }],
    ['no target', { action: 'delete' }],
    // Without a cut-off, "all" would sweep up one that arrived unseen.
    ['everything with no cut-off', { action: 'delete', target: { view: 'inbox' } }],
    ['an empty target', { action: 'delete', target: {} }],
  ])('refuses %s', async (_, body) => {
    expect((await patch(body)).status).toBe(400)
    expect(service.apply).not.toHaveBeenCalled()
  })
})

describe('POST', () => {
  it('is locked in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect((await POST(send('POST', {}))).status).toBe(403)
    expect(service.createNotification).not.toHaveBeenCalled()
  })

  it('makes a test notification elsewhere', async () => {
    service.createNotification.mockResolvedValue({ id: 'n1' })
    expect((await POST(send('POST', { title: 'Hi' }))).status).toBe(200)
    expect(service.createNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hi', userId: 'user1' }))
  })
})
