'use client'

// src/app/NativePushBridge.tsx
//
// Registers the device for native push when the web app is running inside
// the Capacitor shell (see capacitor.config.ts), and routes a tapped
// notification to the thing it is about.
//
// Nothing here runs in a browser. The native check reads the bridge
// Capacitor injects on `window` rather than importing @capacitor/core, so
// a browser visitor never downloads a byte of Capacitor; the plugin itself
// is behind a dynamic import for the same reason, which keeps it out of
// the main bundle and in a chunk only the shell ever asks for.
//
// Why registration is gated on being signed in: the token is stored
// against a user, so there is nobody to store it against until then — and
// the OS permission prompt is worth spending at a moment the player has
// already committed to the game, not on a cold first launch.

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { SIGNED_IN_ATTRIBUTE } from '@/lib/authFlag'

/** The subset of the injected bridge this file needs. */
interface CapacitorBridge {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
}

function nativePlatform(): 'IOS' | 'ANDROID' | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as unknown as { Capacitor?: CapacitorBridge }).Capacitor
  if (!bridge?.isNativePlatform?.()) return null

  const platform = bridge.getPlatform?.()
  if (platform === 'ios') return 'IOS'
  if (platform === 'android') return 'ANDROID'
  // A platform the server has no enum value for. Registering would 400, so
  // stop here rather than send something the API must reject.
  return null
}

export function NativePushBridge() {
  const router = useRouter()

  useEffect(() => {
    const platform = nativePlatform()
    if (!platform) return

    // The flag the layout sets from the access cookie. No session, nobody
    // to register the token to.
    if (!document.documentElement.hasAttribute(SIGNED_IN_ATTRIBUTE)) return

    // `cancelled` guards every await below: an unmount mid-registration
    // must not go on to add listeners nothing will ever remove.
    let cancelled = false
    const teardown: Array<() => void> = []

    const register = async () => {
      try {
        const { PushNotifications } = await import('@capacitor/push-notifications')
        if (cancelled) return

        let status = await PushNotifications.checkPermissions()
        if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
          status = await PushNotifications.requestPermissions()
        }
        if (cancelled) return

        // Denied is a settled answer, not an error. The player can turn it
        // on in OS settings later, and the next launch will see it.
        if (status.receive !== 'granted') return

        const registration = await PushNotifications.addListener(
          'registration',
          async (token) => {
            try {
              await fetch('/api/notifications/device', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                // Same-origin, so the session cookie rides along exactly
                // as it does for every other call the web app makes.
                credentials: 'same-origin',
                body: JSON.stringify({ token: token.value, platform }),
              })
            } catch (error) {
              // A failed registration is not worth interrupting play for:
              // the next launch tries again.
              console.error('Failed to register device for push:', error)
            }
          }
        )
        teardown.push(() => void registration.remove())

        const failure = await PushNotifications.addListener('registrationError', (error) => {
          console.error('Native push registration failed:', error)
        })
        teardown.push(() => void failure.remove())

        // A tapped notification should land on the thing it is about,
        // rather than dumping the player on the home screen to go looking.
        const tapped = await PushNotifications.addListener(
          'pushNotificationActionPerformed',
          (action) => {
            const url = action.notification.data?.url
            // Relative paths only. The payload is server-built, but a push
            // payload is the wrong place to accept an absolute URL that
            // would send the shell to another origin.
            if (typeof url === 'string' && url.startsWith('/')) {
              router.push(url)
            }
          }
        )
        teardown.push(() => void tapped.remove())

        if (cancelled) {
          // Unmounted while the listeners were being attached — run the
          // teardown we just collected rather than leak it.
          teardown.forEach((off) => off())
          return
        }

        await PushNotifications.register()
      } catch (error) {
        console.error('Native push unavailable:', error)
      }
    }

    void register()

    return () => {
      cancelled = true
      teardown.forEach((off) => off())
    }
  }, [router])

  return null
}
