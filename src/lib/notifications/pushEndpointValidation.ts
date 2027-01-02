// src/lib/notifications/pushEndpointValidation.ts
// #303: POST /api/notifications/push used to accept any string as a push
// subscription's `endpoint` — the only check was `typeof endpoint ===
// 'string'`. push-service.ts's sendPushToUser later calls
// `webpush.sendNotification({ endpoint, ... }, body)`, a server-initiated,
// VAPID-signed outbound HTTP request to whatever was stored. Any
// authenticated user (including a freshly self-signed-up one) could
// register `endpoint: "http://169.254.169.254/latest/meta-data/..."` (or
// any internal-network URL) and then trigger a notification to themselves
// — a self-service, repeatable SSRF primitive against internal
// infrastructure and cloud metadata endpoints.
//
// Two layers, not one: an https-only + real-push-service-hostname
// allowlist (closes the whole class — a "public but not a real push
// service" host is rejected even if it isn't a private IP), plus an
// explicit private/loopback/link-local/metadata-range check on the raw
// hostname (a real SSRF guard, reusable anywhere else a server-side fetch
// target comes from user input, not just this one allowlist's blind spot).

import { BlockList, isIP } from 'node:net'

/**
 * Hostnames real browser push services actually use. Exact match, except
 * `*.notify.windows.com` (WNS uses many regional subdomains, e.g.
 * `wns2-xx1p.notify.windows.com`), matched by suffix.
 */
const ALLOWED_PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com', // legacy GCM, still seen from older subscriptions
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
])
const ALLOWED_PUSH_HOST_SUFFIX = '.notify.windows.com'

function isAllowedPushHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return ALLOWED_PUSH_HOSTS.has(lower) || lower.endsWith(ALLOWED_PUSH_HOST_SUFFIX)
}

/**
 * Every range that is not somebody's public server. One address can be written
 * many ways (127.0.0.1 is also ::ffff:7f00:1), and BlockList compares the
 * address itself and not its spelling.
 */
const NOT_PUBLIC = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) NOT_PUBLIC.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [
  // Loopback, unspecified and the old way of writing IPv4; local; link-local; multicast.
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  // These carry an IPv4 address inside them, which could be any of the above.
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16],
] as const) NOT_PUBLIC.addSubnet(net, prefix, 'ipv6')

/**
 * True for a hostname that is a private/loopback/link-local/metadata IP
 * literal — the same class `fetch`ing arbitrary internal infrastructure or
 * a cloud metadata endpoint (169.254.169.254) depends on. Only handles IP
 * literals, not a domain name that *resolves* to one (DNS rebinding) —
 * that needs an async lookup at send time, a separate, deeper hardening
 * layer than registration-time validation can provide on its own. The
 * allowlist above is what actually closes the practical hole here: a real
 * push-service hostname is never going to resolve anywhere private.
 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '')
  if (lower === 'localhost' || lower.endsWith('.localhost')) return true
  if (lower === 'metadata.google.internal' || lower === 'metadata.google.com') return true

  // Only for an actual address: a real hostname starting with "fc" or "fe"
  // (fcm.googleapis.com) is not one.
  const address = lower.replace(/^\[|\]$/g, '')
  const version = isIP(address)
  return version !== 0 && NOT_PUBLIC.check(address, version === 6 ? 'ipv6' : 'ipv4')
}

export interface PushEndpointValidation {
  valid: boolean
  reason?: string
}

/** Validates a push subscription endpoint at registration time — reject
 * outright, don't fail silently later at send time (#303). */
export function validatePushEndpoint(endpoint: string): PushEndpointValidation {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return { valid: false, reason: 'endpoint must be a valid URL' }
  }

  if (url.protocol !== 'https:') {
    return { valid: false, reason: 'endpoint must use https:' }
  }

  if (isPrivateOrLoopbackHost(url.hostname)) {
    return { valid: false, reason: 'endpoint host is not a public address' }
  }

  if (!isAllowedPushHost(url.hostname)) {
    return { valid: false, reason: 'endpoint host is not a recognized push service' }
  }

  return { valid: true }
}
