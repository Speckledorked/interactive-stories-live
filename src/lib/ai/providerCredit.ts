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

interface Credit {
  /** Prepaid balance plus whatever a Token Pass has left this month. */
  dollars: number
  /** Whether a call made now would be paid for. */
  canPay: boolean
  hasPass: boolean
}

let remembered: { credit: Credit | null; at: number } | null = null

/** A call was just refused for want of credit, whatever the balance says. */
export function noteCreditRefusal(): void {
  remembered = { credit: { dollars: 0, canPay: false, hasPass: hasTokenPass() }, at: Date.now() }
}

/** For tests, and for a person asking to see it as it stands. */
export function forgetCredit(): void {
  remembered = null
}

/** Whether the account had a Token Pass when last asked. Never asks. */
export function hasTokenPass(): boolean {
  return remembered?.credit?.hasPass ?? false
}

function amount(value: unknown): number | null {
  const parsed = typeof value === 'string' && value !== '' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
}

/** Pure: what the gateway's answer comes to, or null when it cannot be read. */
export function readCredit(body: any): Credit | null {
  const balance = amount(body?.balance)
  if (balance === null) return null
  const pass = body.token_pass
  if (!pass) return { dollars: balance, canPay: balance > 0, hasPass: false }
  // The gateway sends null when it cannot read the pass just now; the cheaper
  // pass also allows only so much every five hours.
  const left = amount(pass.remaining)
  const limit = amount(pass.window?.limit)
  const windowSpent = limit !== null && (amount(pass.window?.used) ?? 0) >= limit
  const passPays = left === null || (left > 0 && !windowSpent)
  return { dollars: balance + (left ?? 0), canPay: balance > 0 || passPays, hasPass: true }
}

/** Null when it cannot be known: no gateway, or no answer. Asking is free. */
async function askForCredit(): Promise<Credit | null> {
  if (!usingGateway()) return null
  if (remembered && Date.now() - remembered.at < REMEMBER_MS) return remembered.credit
  let credit: Credit | null = null
  try {
    const response = await fetch(`${aiBaseUrl()}/credits`, {
      headers: { Authorization: `Bearer ${chatApiKey()}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    credit = response.ok ? readCredit(await response.json()) : null
  } catch (error) {
    console.error('Could not read the AI credit balance (non-critical):', error)
  }
  remembered = { credit, at: Date.now() }
  return credit
}

/** Dollars left, or null when that cannot be known. */
export async function creditLeft(): Promise<number | null> {
  return (await askForCredit())?.dollars ?? null
}

/** Not knowing never stops play. */
export async function outOfCredit(): Promise<boolean> {
  return (await askForCredit())?.canPay === false
}
