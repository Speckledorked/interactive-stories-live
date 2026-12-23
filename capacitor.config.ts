// capacitor.config.ts
//
// The native shell for MythOS — a WebView wrapper around the deployed web
// app, not a second client.
//
// Why a wrapper rather than a rewrite. Auth is httpOnly cookies, which JS
// can never read; a WebView keeps that exactly as it is on the web, so the
// app needs no bearer-token path and no second auth surface to get wrong.
// A React Native or Swift client would have needed one.
//
// Why `server.url` rather than a bundled build. This is a server-rendered
// Next.js app — API routes, server components, cookie auth — so there is
// no static export to bundle. The shell therefore loads the live site, and
// a release never has to ship through app review to deliver a web change.
// The cost is that the app needs the network to do anything, which is what
// webDir's fallback page below is for.
//
// The reason the shell exists at all is push. iOS delivers Web Push only
// to sites the user has added to the Home Screen first, a flow almost
// nobody completes, and this game's loop is "the world moved while you
// were away" — the notification IS the product. The shell gets APNs
// proper. See src/lib/notifications/device-push.ts for the other end.

import type { CapacitorConfig } from '@capacitor/cli'

// The site the shell loads. Read from the same variable the web app and
// its email links use, so there is one answer to "where does this
// deployment live" rather than a second copy to drift.
const serverUrl = process.env.CAPACITOR_SERVER_URL || process.env.NEXT_PUBLIC_APP_URL

// Fail loudly. A shell built with this unset would compile, install, and
// open a blank screen — or worse, point a shipped build at localhost.
if (!serverUrl) {
  throw new Error(
    'Set NEXT_PUBLIC_APP_URL (or CAPACITOR_SERVER_URL) before running a Capacitor command. ' +
      'It is the site the native shell loads; without it the build would ship pointing nowhere.'
  )
}

if (!serverUrl.startsWith('https://')) {
  throw new Error(
    `The native shell must load the site over https (got "${serverUrl}"). ` +
      'Session cookies are Secure, so a cleartext origin cannot hold a login.'
  )
}

const config: CapacitorConfig = {
  appId: 'com.mythos.play',
  appName: 'MythOS',

  // Required by the CLI even with server.url set, and earns its keep: the
  // shell shows this when it cannot reach the site, instead of a white
  // screen that reads as a broken app.
  webDir: 'capacitor/fallback',

  server: {
    url: serverUrl,
    // The app's own origin, so cookies set by the site are first-party in
    // the WebView and a login survives a restart.
    hostname: new URL(serverUrl).hostname,
    androidScheme: 'https',
    iosScheme: 'https',
    // No plaintext, ever: the session cookie is Secure.
    cleartext: false,
  },

  ios: {
    // Let the page's own background show through, so the status bar area
    // matches the parchment instead of flashing white on load.
    backgroundColor: '#f7f3ec',
    contentInset: 'always',
  },

  android: {
    backgroundColor: '#f7f3ec',
  },

  plugins: {
    PushNotifications: {
      // Ask the OS to present the notification itself when the app is in
      // the foreground too. Without this, a push that arrives while the
      // player is reading a scene is silently swallowed.
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
}

export default config
