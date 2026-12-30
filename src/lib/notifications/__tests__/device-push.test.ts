// src/lib/notifications/__tests__/device-push.test.ts
//
// Native push delivery for the app wrapper. As with push-service.test.ts,
// what is worth pinning down is not "does FCM work" but the parts a
// hand-rolled sender gets wrong: pruning genuinely dead tokens while NOT
// pruning on a transient fault or on a payload bug of our own, degrading
// cleanly with no credentials, and not re-authenticating per send.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { sign } = vi.hoisted(() => ({ sign: vi.fn() }))
vi.mock('jsonwebtoken', () => ({ default: { sign } }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    deviceToken: {
      findMany: vi.fn(),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
      upsert: vi.fn(async () => ({})),
    },
  },
}))

import { prisma } from '@/lib/prisma'

const device = (token: string, platform: 'IOS' | 'ANDROID' = 'IOS') => ({
  id: token,
  userId: 'u1',
  token,
  platform,
  appVersion: null,
})

const ORIGINAL_ENV = { ...process.env }

/** A fetch stub: the first call is the OAuth exchange, every later call is
 *  a message send answered by `sendStatus` (per-call, in order). */
function stubFetch(sendStatus: number[] | number = 200) {
  const statuses = Array.isArray(sendStatus) ? [...sendStatus] : null
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (String(url).includes('oauth2.googleapis.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'at-1', expires_in: 3600 }),
      } as unknown as Response
    }
    const status = statuses ? (statuses.shift() ?? 200) : (sendStatus as number)
    return { ok: status >= 200 && status < 300, status } as unknown as Response
  })
}

function configure() {
  process.env.FCM_PROJECT_ID = 'proj'
  process.env.FCM_CLIENT_EMAIL = 'svc@proj.iam.gserviceaccount.com'
  process.env.FCM_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----'
}

const payload = { title: 'The world moved', message: 'Two turns passed while you were away.' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  sign.mockReset().mockReturnValue('signed-assertion')
  delete process.env.FCM_PROJECT_ID
  delete process.env.FCM_CLIENT_EMAIL
  delete process.env.FCM_PRIVATE_KEY
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
  vi.restoreAllMocks()
})

describe('sendNativePushToUser', () => {
  it('is a no-op without credentials, and never touches the network', async () => {
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    const { sendNativePushToUser } = await import('../device-push')

    expect(await sendNativePushToUser('u1', payload)).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    // Not even a query: an unconfigured deployment should cost nothing.
    expect(prisma.deviceToken.findMany).not.toHaveBeenCalled()
  })

  it('delivers to every registered device and reports the count', async () => {
    configure()
    vi.stubGlobal('fetch', stubFetch(200))
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([
      device('tok-a'),
      device('tok-b', 'ANDROID'),
    ] as never)

    const { sendNativePushToUser } = await import('../device-push')
    expect(await sendNativePushToUser('u1', payload)).toBe(2)
    expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled()
    expect(prisma.deviceToken.updateMany).toHaveBeenCalled()
  })

  it('prunes a token FCM reports as unregistered (404)', async () => {
    configure()
    vi.stubGlobal('fetch', stubFetch([404, 200]))
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([
      device('dead'),
      device('live'),
    ] as never)

    const { sendNativePushToUser } = await import('../device-push')
    expect(await sendNativePushToUser('u1', payload)).toBe(1)
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({
      where: { token: { in: ['dead'] } },
    })
  })

  it('does NOT prune on a transient 5xx — an outage must not unsubscribe anyone', async () => {
    configure()
    vi.stubGlobal('fetch', stubFetch(503))
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a'), device('b')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    expect(await sendNativePushToUser('u1', payload)).toBe(0)
    expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled()
  })

  it('does NOT prune on 400 — a payload bug of ours would delete every device at once', async () => {
    configure()
    vi.stubGlobal('fetch', stubFetch(400))
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a'), device('b')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    expect(await sendNativePushToUser('u1', payload)).toBe(0)
    expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled()
  })

  it('does not throw when the network fails outright', async () => {
    configure()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('oauth2')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ access_token: 'at-1', expires_in: 3600 }),
          } as unknown as Response
        }
        throw new Error('socket hang up')
      })
    )
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    await expect(sendNativePushToUser('u1', payload)).resolves.toBe(0)
    expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled()
  })

  it('returns 0 rather than throwing when the token exchange fails', async () => {
    configure()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401 }) as unknown as Response)
    )
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    expect(await sendNativePushToUser('u1', payload)).toBe(0)
  })

  it('returns 0 and names the variable when the private key cannot sign', async () => {
    configure()
    const fetchMock = stubFetch()
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a')] as never)
    // The real library, so this pins what an unparseable key actually does.
    const real = await vi.importActual<typeof import('jsonwebtoken')>('jsonwebtoken')
    const realSign = (real as unknown as { default?: typeof real }).default?.sign ?? real.sign
    sign.mockImplementation(realSign as never)

    const { sendNativePushToUser } = await import('../device-push')
    await expect(sendNativePushToUser('u1', payload)).resolves.toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('FCM_PRIVATE_KEY'),
      expect.any(String)
    )
  })

  it('reuses one access token across sends instead of re-authenticating each time', async () => {
    configure()
    const fetchMock = stubFetch(200)
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    await sendNativePushToUser('u1', payload)
    await sendNativePushToUser('u1', payload)

    const exchanges = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('oauth2.googleapis.com')
    )
    expect(exchanges).toHaveLength(1)
  })

  it('sends every data value as a string, as FCM requires', async () => {
    configure()
    const fetchMock = stubFetch(200)
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(prisma.deviceToken.findMany).mockResolvedValue([device('a')] as never)

    const { sendNativePushToUser } = await import('../device-push')
    await sendNativePushToUser('u1', {
      ...payload,
      actionUrl: '/campaigns/c1',
      notificationId: 'n1',
      data: { turn: 12 },
    })

    const send = fetchMock.mock.calls.find(([url]) => String(url).includes('fcm.googleapis.com'))
    const body = JSON.parse(String(send?.[1]?.body))
    expect(body.message.token).toBe('a')
    expect(body.message.notification).toEqual({ title: payload.title, body: payload.message })
    for (const [key, value] of Object.entries(body.message.data)) {
      expect(typeof value, `data.${key} must be a string`).toBe('string')
    }
    expect(body.message.data.url).toBe('/campaigns/c1')
    expect(JSON.parse(body.message.data.data)).toEqual({ turn: 12 })
  })
})
