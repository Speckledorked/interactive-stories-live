# The native app wrapper

MythOS's phone app is the deployed web app running inside a Capacitor
shell, not a second client. This document covers what is built, what is
not, and what has to happen outside this repository.

## Why an app at all

Push. iOS delivers Web Push only to a site the player has already added to
their Home Screen through Share → Add to Home Screen, a flow almost nobody
completes. MythOS's loop is "the world moved while you were away", so the
notification *is* the product, and on iPhone the web cannot reliably
deliver it. The shell gets APNs proper.

Everything else about an app — store presence, an icon on the home screen —
is a bonus on top of that one reason.

## Why a wrapper rather than a rewrite

Auth is httpOnly cookies, which JavaScript can never read. A WebView keeps
that exactly as it is on the web, so the app needs no bearer-token path and
no second auth surface to get wrong. A React Native or Swift client would
have needed one, and would have reopened a decision that was deliberately
closed.

The shell loads the live site (`server.url` in `capacitor.config.ts`)
rather than bundling a build, because this is a server-rendered Next.js app
with API routes and cookie auth — there is no static export to bundle. Two
consequences follow: a web change reaches the app without going through
store review, and the app needs the network to do anything. The second is
what `capacitor/fallback/index.html` exists for.

## What is built and verified

- `prisma/migrations/20261223120000_device_tokens/` — the `DeviceToken`
  table, separate from `PushSubscription` because Web Push is a URL plus
  two encryption keys and native push is one opaque token.
- `src/lib/notifications/device-push.ts` — FCM HTTP v1 delivery, the OAuth
  exchange, token caching, and pruning that fires only on a definitive 404.
- `src/app/api/notifications/device/route.ts` — registration and sign-out
  deregistration, scoped to the calling user.
- `src/app/NativePushBridge.tsx` — registers the device inside the shell and
  routes a tapped notification. Loads nothing in a browser.
- `capacitor.config.ts` and `capacitor/fallback/index.html`.

Tests: `src/lib/notifications/__tests__/device-push.test.ts` and
`src/app/api/notifications/device/__tests__/route.test.ts`.

## What is NOT built

**No iOS or Android project has been generated, and no binary exists.**
`npx cap add ios` / `npx cap add android` have not been run. Nothing here
has been tested against a real device or a real FCM project — the delivery
path is verified against a mocked FCM, which proves the pruning and
degradation rules, not that Apple accepts the payload.

## What only a human can do

| Thing | Cost | Notes |
| --- | --- | --- |
| Apple Developer Program | $99/year | Required for TestFlight and the App Store. |
| Google Play Console | $25 once | Required for Play. |
| Firebase project | free tier | Provides the FCM credentials below. |
| APNs auth key (`.p8`) | free | Generated in the Apple developer portal, uploaded to Firebase so FCM can relay to iOS. |
| Store listing | — | Icon, screenshots, description, privacy labels. Usually what stalls a launch, not the code. |

### Environment variables

Set these in Vercel once the Firebase service account exists. Until they
are set, native push degrades to a no-op and logs once — email, in-app and
Web Push are unaffected, exactly as Web Push behaves without VAPID keys.

- `FCM_PROJECT_ID`
- `FCM_CLIENT_EMAIL`
- `FCM_PRIVATE_KEY` (newlines may be stored as literal `\n`)

`NEXT_PUBLIC_APP_URL` must also be set wherever a Capacitor command runs —
it is the site the shell loads, and the config refuses to build without it
rather than ship a build pointing at localhost.

## Building without a Mac

Android needs no Mac at all. It builds on Linux or Windows with the Android
SDK, or in CI, so **Android is the cheaper first target** and proves the
whole push path end to end before any Apple money is spent.

iOS is harder but not blocked. Xcode runs only on macOS, so the signed
build must happen on a macOS machine — but that machine can be rented:

- **GitHub Actions macOS runners.** The repository is already here. Note
  that macOS minutes bill at a multiplier against the included allowance on
  private repositories; check current pricing before relying on it.
- **Codemagic / Bitrise / Capacitor-focused services** (Capawesome Cloud,
  Capgo) are the managed alternatives.

Signing is the fiddly part, and is the usual cause of a failed first
attempt. The common approach without a Mac is an App Store Connect API key
with `fastlane match`. Bundle-ID mismatches between `capacitor.config.ts`
(`com.mythos.play`), the Xcode project and the Apple App ID are the most
frequent failure.

These are starting points gathered from vendor documentation, not a path
anyone has walked for this repository yet. Verify pricing and current
workflow details against official docs.

## Order of work

1. Firebase project and the three environment variables.
2. `npx cap add android`, build, and confirm a real push arrives.
3. Apple Developer account, APNs key, then iOS via a cloud macOS runner.
4. Store listings — last, and not before the world directory has something
   in it. A store debut is the one step here that cannot be retried.
