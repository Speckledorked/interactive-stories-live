// src/app/api/notifications/device/route.ts
//
// Native push registration for the app wrapper, the counterpart to
// ../push/route.ts for browsers.
//
// POST stores the device's FCM registration token; DELETE forgets it, and
// the shell calls DELETE on sign-out so the next person to pick up the
// handset does not receive the previous user's notifications.
//
// Why there is no endpoint validation here, unlike the Web Push route.
// That route validates its endpoint because the endpoint IS the outbound
// request target — storing an unchecked one hands an attacker a
// server-initiated request to a host of their choosing (#303). A native
// token is not a URL and is never dialled: device-push.ts always posts to
// fcm.googleapis.com and passes the token as a body field, so there is no
// SSRF surface to guard. It is still length-bounded below, because an
// unbounded client-supplied string should not reach the database.

import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/lib/auth'
import { saveDeviceToken, deleteDeviceToken } from '@/lib/notifications/device-push'

/** Real FCM tokens run to a couple of hundred characters. This is loose
 *  enough to survive a format change and tight enough to reject junk. */
const MAX_TOKEN_LENGTH = 4096
const MAX_APP_VERSION_LENGTH = 64

const PLATFORMS = ['IOS', 'ANDROID'] as const
type Platform = (typeof PLATFORMS)[number]

function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as readonly string[]).includes(value)
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json().catch(() => ({}))
    const token: unknown = body?.token
    const platform: unknown = body?.platform
    const appVersion: unknown = body?.appVersion

    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
      return NextResponse.json(
        { error: 'A device registration token is required' },
        { status: 400 }
      )
    }

    if (!isPlatform(platform)) {
      return NextResponse.json(
        { error: `platform must be one of ${PLATFORMS.join(', ')}` },
        { status: 400 }
      )
    }

    await saveDeviceToken({
      userId: user.userId,
      token,
      platform,
      appVersion:
        typeof appVersion === 'string' ? appVersion.slice(0, MAX_APP_VERSION_LENGTH) : null,
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Save device token error:', error)
    return NextResponse.json({ error: 'Failed to save device token' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getUser(request)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json().catch(() => ({}))
    const token: unknown = body?.token
    if (typeof token !== 'string') {
      return NextResponse.json({ error: 'token is required' }, { status: 400 })
    }

    // Scoped to the caller: a token can only be removed by the user it is
    // currently registered to, so one account cannot unsubscribe another's
    // device by guessing or replaying a token.
    await deleteDeviceToken(user.userId, token)
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete device token error:', error)
    return NextResponse.json({ error: 'Failed to delete device token' }, { status: 500 })
  }
}
