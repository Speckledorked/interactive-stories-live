// src/lib/notifications/device-push.ts
//
// Native push delivery for the app wrapper, beside push-service.ts's Web
// Push rather than replacing it.
//
// Why both exist. Web Push reaches desktop browsers and Android browsers
// well, and on iOS reaches only users who have added the site to their
// Home Screen first — a flow almost nobody completes. That matters more
// here than it would elsewhere: this game's loop is "the world moved while
// you were away", so the notification IS the product, and losing it on
// iPhones loses the loop on half the userbase. The native shell closes
// that, and a user may legitimately have both (a laptop browser and a
// phone), so the two channels fan out independently.
//
// Transport is FCM HTTP v1 for both platforms. Firebase relays to APNs for
// iOS, so one credential and one code path covers both, and this file does
// not need an Apple signing key of its own.
//
// Auth is done here rather than through firebase-admin. The whole exchange
// is a signed JWT traded for an access token, `jsonwebtoken` is already a
// dependency, and the alternative is a large bundle in every serverless
// function for two HTTP calls.
//
// Configuration: FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY, from a
// Firebase service account. With none configured this degrades to a no-op
// and logs once — exactly as Web Push does without VAPID keys, so a
// deployment without native push is a supported state and not a broken
// one.

import jwt from 'jsonwebtoken'
import { prisma } from '@/lib/prisma'
import type { PushPayload } from './push-service'

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

/** Re-fetch an access token this long before it actually expires, so a
 *  send never races the expiry it just checked. */
const TOKEN_REFRESH_MARGIN_MS = 60_000

let warnedUnconfigured = false
let cachedToken: { value: string; expiresAt: number } | null = null

interface FcmCredentials {
  projectId: string
  clientEmail: string
  privateKey: string
}

/**
 * The service account, or null when native push is not configured.
 *
 * Logs once rather than per send: an unconfigured deployment would
 * otherwise write a line for every notification to every user.
 */
function credentials(): FcmCredentials | null {
  const projectId = process.env.FCM_PROJECT_ID
  const clientEmail = process.env.FCM_CLIENT_EMAIL
  // Stored with literal \n escapes, because an environment variable cannot
  // carry real newlines in most dashboards. A key pasted with real
  // newlines still works — the replace is a no-op on it.
  const privateKey = process.env.FCM_PRIVATE_KEY?.replace(/\\n/g, '\n')

  if (!projectId || !clientEmail || !privateKey) {
    if (!warnedUnconfigured) {
      console.warn(
        'Native push is not configured (FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY). ' +
          'App notifications are disabled; web push, email and in-app delivery are unaffected.'
      )
      warnedUnconfigured = true
    }
    return null
  }

  return { projectId, clientEmail, privateKey }
}

/**
 * A Google access token for FCM, cached until shortly before it expires.
 *
 * Returns null on any failure rather than throwing: a credential problem
 * must not take down the notification it was carrying, which is already
 * written as an in-app row by the time this runs.
 */
async function accessToken(creds: FcmCredentials): Promise<string | null> {
  if (cachedToken && cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
    return cachedToken.value
  }

  const now = Math.floor(Date.now() / 1000)

  // Signing parses the key, so a mis-pasted FCM_PRIVATE_KEY throws here,
  // before any request is made. Named separately from a failed exchange
  // because the fix is different: re-paste the key.
  let assertion: string
  try {
    assertion = jwt.sign(
      { iss: creds.clientEmail, scope: FCM_SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 },
      creds.privateKey,
      { algorithm: 'RS256' }
    )
  } catch (error) {
    console.error(
      'FCM_PRIVATE_KEY could not be used to sign; check how it was pasted:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return null
  }

  try {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    })

    if (!response.ok) {
      console.error('FCM token exchange failed:', response.status)
      return null
    }

    const data = (await response.json()) as { access_token?: string; expires_in?: number }
    if (!data.access_token) return null

    cachedToken = {
      value: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    }
    return cachedToken.value
  } catch (error) {
    console.error('FCM token exchange failed:', error)
    return null
  }
}

/**
 * Whether a send failure means this token is permanently dead.
 *
 * ONLY 404. FCM returns it for UNREGISTERED — the app was deleted, or the
 * token was rotated — and that is the one response that is definitive.
 *
 * 400 is deliberately NOT treated as gone even though it covers a
 * malformed token, because it also covers a malformed PAYLOAD. A bug in
 * the body this file builds would return 400 for every device at once and
 * delete the entire table. Same reasoning as push-service.ts's narrow
 * 404/410 rule: a momentary fault must not unsubscribe the userbase.
 */
function isGoneStatus(status: number): boolean {
  return status === 404
}

/**
 * FCM requires every value in `data` to be a string. Anything structured
 * is serialised rather than dropped, so the shell can parse it back.
 */
function stringifyData(payload: PushPayload): Record<string, string> {
  const data: Record<string, string> = { url: payload.actionUrl || '/' }
  if (payload.notificationId) data.notificationId = payload.notificationId
  if (payload.data !== undefined && payload.data !== null) {
    data.data = typeof payload.data === 'string' ? payload.data : JSON.stringify(payload.data)
  }
  return data
}

/**
 * Send a push to every device a user has registered.
 *
 * Returns how many were delivered. Never throws, for the reason the Web
 * Push counterpart gives: push is one channel among several, and a dead
 * device must not take down the notification it was carrying.
 */
export async function sendNativePushToUser(userId: string, payload: PushPayload): Promise<number> {
  const creds = credentials()
  if (!creds) return 0

  const devices = await prisma.deviceToken.findMany({ where: { userId } })
  if (devices.length === 0) return 0

  const token = await accessToken(creds)
  if (!token) return 0

  const endpoint = `https://fcm.googleapis.com/v1/projects/${creds.projectId}/messages:send`
  const data = stringifyData(payload)

  const stale: string[] = []
  const delivered: string[] = []

  await Promise.all(
    devices.map(async (device) => {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token: device.token,
              notification: { title: payload.title, body: payload.message },
              data,
            },
          }),
        })

        if (response.ok) {
          delivered.push(device.token)
        } else if (isGoneStatus(response.status)) {
          stale.push(device.token)
        } else {
          console.error(`Native push failed (${device.platform}):`, response.status)
        }
      } catch (error) {
        console.error(`Native push failed (${device.platform}):`, error)
      }
    })
  )

  if (stale.length > 0) {
    await prisma.deviceToken
      .deleteMany({ where: { token: { in: stale } } })
      .catch((err) => console.error('Failed to prune dead device tokens:', err))
  }

  if (delivered.length > 0) {
    await prisma.deviceToken
      .updateMany({ where: { token: { in: delivered } }, data: { lastUsedAt: new Date() } })
      .catch(() => { /* bookkeeping only */ })
  }

  return delivered.length
}

/**
 * Register (or refresh) a device's token.
 *
 * Keyed on the token, which is unique per device install: re-registering
 * the same device updates its row rather than adding a second recipient
 * that would deliver a duplicate of every notification.
 *
 * A token can move between users on a shared device, so the upsert
 * reassigns userId rather than assuming it is stable.
 */
export async function saveDeviceToken(params: {
  userId: string
  token: string
  platform: 'IOS' | 'ANDROID'
  appVersion?: string | null
}): Promise<void> {
  const { userId, token, platform, appVersion } = params
  await prisma.deviceToken.upsert({
    where: { token },
    create: { userId, token, platform, appVersion: appVersion ?? null },
    update: { userId, platform, appVersion: appVersion ?? null, lastUsedAt: new Date() },
  })
}

/** Forget a device — used on sign-out, so the next person to use the
 *  handset does not receive the previous user's notifications. */
export async function deleteDeviceToken(userId: string, token: string): Promise<void> {
  await prisma.deviceToken.deleteMany({ where: { userId, token } })
}

/** Test seam: the module caches an access token and warns once, both of
 *  which outlive a single test. */
export function __resetDevicePushStateForTests(): void {
  cachedToken = null
  warnedUnconfigured = false
}
