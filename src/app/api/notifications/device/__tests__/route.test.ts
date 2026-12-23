// src/app/api/notifications/device/__tests__/route.test.ts
//
// Native push registration for the app wrapper. The assertions here are
// behavioural rather than gate-and-shape (#399): what matters is not that
// a bad request gets a 400, but that the row written is scoped to the
// CALLER — a token registered against the wrong user sends one player's
// "the world moved" notifications to another's phone.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/auth', () => ({ getUser: vi.fn() }))
vi.mock('@/lib/notifications/device-push', () => ({
  saveDeviceToken: vi.fn(async () => undefined),
  deleteDeviceToken: vi.fn(async () => undefined),
}))

import { getUser } from '@/lib/auth'
import { saveDeviceToken, deleteDeviceToken } from '@/lib/notifications/device-push'
import { POST, DELETE } from '../route'

const request = (method: 'POST' | 'DELETE', body: unknown) =>
  new NextRequest('http://localhost/api/notifications/device', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  ;(getUser as any).mockResolvedValue({ userId: 'user1' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST', () => {
  it('rejects an unauthenticated request without storing anything', async () => {
    ;(getUser as any).mockResolvedValue(null)
    const response = await POST(request('POST', { token: 't', platform: 'IOS' }))

    expect(response.status).toBe(401)
    expect(saveDeviceToken).not.toHaveBeenCalled()
  })

  it('stores the token against the caller, not against any id in the body', async () => {
    const response = await POST(
      request('POST', {
        token: 'fcm-token',
        platform: 'ANDROID',
        appVersion: '1.3.0',
        // A client-supplied userId must be ignored outright.
        userId: 'someone-else',
      })
    )

    expect(response.status).toBe(200)
    expect(saveDeviceToken).toHaveBeenCalledWith({
      userId: 'user1',
      token: 'fcm-token',
      platform: 'ANDROID',
      appVersion: '1.3.0',
    })
  })

  it('rejects a missing or empty token', async () => {
    for (const body of [{ platform: 'IOS' }, { token: '', platform: 'IOS' }]) {
      const response = await POST(request('POST', body))
      expect(response.status).toBe(400)
    }
    expect(saveDeviceToken).not.toHaveBeenCalled()
  })

  it('rejects an unbounded token rather than letting it reach the database', async () => {
    const response = await POST(
      request('POST', { token: 'x'.repeat(4097), platform: 'IOS' })
    )

    expect(response.status).toBe(400)
    expect(saveDeviceToken).not.toHaveBeenCalled()
  })

  it('rejects a platform outside the enum, including lowercase', async () => {
    for (const platform of ['ios', 'WEB', 'DESKTOP', 42, null, undefined]) {
      const response = await POST(request('POST', { token: 't', platform }))
      expect(response.status, `platform ${String(platform)} should be rejected`).toBe(400)
    }
    expect(saveDeviceToken).not.toHaveBeenCalled()
  })

  it('truncates an over-long appVersion instead of rejecting the registration', async () => {
    // The version is diagnostic. A shell reporting a silly value should
    // still get its push, so this bounds rather than refuses.
    await POST(request('POST', { token: 't', platform: 'IOS', appVersion: 'v'.repeat(200) }))

    const call = vi.mocked(saveDeviceToken).mock.calls[0][0]
    expect(call.appVersion).toHaveLength(64)
  })

  it('stores a null appVersion when the shell does not report one', async () => {
    await POST(request('POST', { token: 't', platform: 'IOS' }))

    expect(vi.mocked(saveDeviceToken).mock.calls[0][0].appVersion).toBeNull()
  })

  it('returns 400 rather than 500 on a malformed body', async () => {
    const malformed = new NextRequest('http://localhost/api/notifications/device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })

    expect((await POST(malformed)).status).toBe(400)
    expect(saveDeviceToken).not.toHaveBeenCalled()
  })
})

describe('DELETE', () => {
  it('rejects an unauthenticated request without deleting anything', async () => {
    ;(getUser as any).mockResolvedValue(null)
    const response = await DELETE(request('DELETE', { token: 't' }))

    expect(response.status).toBe(401)
    expect(deleteDeviceToken).not.toHaveBeenCalled()
  })

  it('scopes the delete to the caller, so one account cannot unregister another device', async () => {
    const response = await DELETE(request('DELETE', { token: 'someone-elses-token' }))

    expect(response.status).toBe(200)
    expect(deleteDeviceToken).toHaveBeenCalledWith('user1', 'someone-elses-token')
  })

  it('requires a token', async () => {
    const response = await DELETE(request('DELETE', {}))

    expect(response.status).toBe(400)
    expect(deleteDeviceToken).not.toHaveBeenCalled()
  })
})
