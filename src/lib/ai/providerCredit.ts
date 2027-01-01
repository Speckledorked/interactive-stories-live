// src/lib/ai/providerCredit.ts
//
// How much credit the AI gateway account has left. It is prepaid, so when it
// runs out every call is refused until somebody adds more.

import { usingGateway, chatApiKey, aiBaseUrl } from './provider'

const CHECK_TIMEOUT_MS = 3000
const REMEMBER_MS = 30_000

/** The provider refused a call because the account has no credit left. */
export class OutOfCreditError extends Error {
  constructor() {
    super('The AI account is out of credit')
    this.name = 'OutOfCreditError'
  }
}

/** Pure: whether a refused call was refused for want of credit. */
export function isCreditRefusal(status: number, body: string): boolean {
  if (status === 402) return true
  return status === 403 && /customer_verification_required|insufficient[_ ](funds|credit|quota)|add credit/i.test(body)
}

let remembered: { dollars: number | null; at: number } | null = null

/** A call was just refused for want of credit, whatever the balance says. */
export function noteCreditRefusal(): void {
  remembered = { dollars: 0, at: Date.now() }
}

/** For tests, and for a person asking to see it as it stands. */
export function forgetCredit(): void {
  remembered = null
}

/**
 * Dollars left, or null when that cannot be known (no gateway, or it did not
 * answer). Null never stops play. Asking is free.
 */
export async function creditLeft(): Promise<number | null> {
  if (!usingGateway()) return null
  if (remembered && Date.now() - remembered.at < REMEMBER_MS) return remembered.dollars
  let dollars: number | null = null
  try {
    const response = await fetch(`${aiBaseUrl()}/credits`, {
      headers: { Authorization: `Bearer ${chatApiKey()}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    const balance = response.ok ? (await response.json())?.balance : null
    const parsed = balance === null || balance === undefined || balance === '' ? NaN : Number(balance)
    dollars = Number.isFinite(parsed) ? parsed : null
  } catch (error) {
    console.error('Could not read the AI credit balance (non-critical):', error)
  }
  remembered = { dollars, at: Date.now() }
  return dollars
}

export async function outOfCredit(): Promise<boolean> {
  const dollars = await creditLeft()
  return dollars !== null && dollars <= 0
}
