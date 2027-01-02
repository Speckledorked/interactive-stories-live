// SSRF guard for server-side fetches of a URL a player or host supplied.
//
// Lore import (paste is local; URL and wiki crawl are not) fetches
// whatever address it is given. Until this existed, `new URL(...)` was
// the only check, so a campaign admin — anyone who can create a campaign
// — could point the worker at loopback, link-local metadata, or a
// hostname that resolves there, including through a redirect.
//
// The hostname check is the same one push-subscription registration
// already uses (`isPrivateOrLoopbackHost`). DNS lookup closes the gap
// that check names in its own comment: a public-looking name that
// resolves to a private address. Redirects are followed by hand so each
// hop is checked the same way; `redirect: 'follow'` would let the
// runtime walk onto a private address after the first check passed.

import dns from 'node:dns/promises'
import { isPrivateOrLoopbackHost } from '@/lib/notifications/pushEndpointValidation'

const MAX_REDIRECTS = 5

export class UnsafeOutboundUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeOutboundUrlError'
  }
}

/** Turn an http lore URL into https. Other schemes are left unchanged. */
export function upgradeHttpToHttps(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new UnsafeOutboundUrlError('URL is not valid')
  }
  if (url.protocol === 'http:') url.protocol = 'https:'
  return url.toString()
}

export async function assertPublicHttpsUrl(raw: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(upgradeHttpToHttps(raw))
  } catch (error) {
    if (error instanceof UnsafeOutboundUrlError) throw error
    throw new UnsafeOutboundUrlError('URL is not valid')
  }

  if (url.protocol !== 'https:') {
    throw new UnsafeOutboundUrlError('URL must use https')
  }

  if (url.username || url.password) {
    throw new UnsafeOutboundUrlError('URL must not include credentials')
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  if (!hostname || isPrivateOrLoopbackHost(hostname)) {
    throw new UnsafeOutboundUrlError('URL host is not a public address')
  }

  let addresses: Array<{ address: string }>
  try {
    addresses = await dns.lookup(hostname, { all: true })
  } catch {
    throw new UnsafeOutboundUrlError('URL host could not be resolved')
  }

  if (addresses.length === 0) {
    throw new UnsafeOutboundUrlError('URL host could not be resolved')
  }

  for (const { address } of addresses) {
    if (isPrivateOrLoopbackHost(address)) {
      throw new UnsafeOutboundUrlError('URL host is not a public address')
    }
  }

  return url
}

/**
 * Fetch an https URL after checking the host, then re-check every
 * redirect target. Callers pass the same headers/signal they would have
 * given `fetch`.
 */
export async function fetchPublicHttps(raw: string, init: RequestInit = {}): Promise<Response> {
  // http is upgraded first so a stored or pasted lore URL still goes
  // through the same host, DNS, and redirect checks as an https one.
  // A failed https response is returned to the caller: wiki probing
  // treats a 404 as "try the next API path", and a single-page import
  // already turns a non-OK status into a fetch error.
  let current = upgradeHttpToHttps(raw)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHttpsUrl(current)
    const response = await fetch(current, { ...init, redirect: 'manual' })
    // Tests often stub `{ ok, json }` without a status. A missing status
    // is not a redirect; only a real 3xx is followed.
    const status = response.status
    if (typeof status !== 'number' || status < 300 || status >= 400) {
      return response
    }
    const location = response.headers.get('location')
    if (!location) {
      throw new UnsafeOutboundUrlError('Redirect missing Location')
    }
    current = upgradeHttpToHttps(new URL(location, current).toString())
  }
  throw new UnsafeOutboundUrlError('Too many redirects')
}
