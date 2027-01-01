// Shared by the server pipeline (portraits.ts) and the browser, so it must
// stay free of server imports.

export type PortraitKind = 'character' | 'npc'
/** BLOCKED: refused for how they are described, so only new words will help. FAILED may work next time. */
export type PortraitStatus = 'NONE' | 'PENDING' | 'READY' | 'FAILED' | 'BLOCKED'

/** What a client needs to show one portrait. */
export interface PortraitState {
  url: string | null
  status: PortraitStatus
}

/** A request this old was lost with its worker, so it no longer counts. */
export const PORTRAIT_STALE_MS = 3 * 60 * 1000

/** A finished portrait can be replaced once a day: each one costs money. */
export const PORTRAIT_REPAINT_MS = 24 * 60 * 60 * 1000

/** The stored columns as a client should read them. */
export function portraitState(
  row: { portraitUrl?: string | null; portraitStatus?: string | null; portraitRequestedAt?: Date | string | null },
  now = Date.now()
): PortraitState {
  const url = row.portraitUrl ?? null
  const status = (row.portraitStatus ?? 'NONE') as PortraitStatus
  const requestedAt = row.portraitRequestedAt ? new Date(row.portraitRequestedAt).getTime() : 0
  if (status === 'PENDING' && now - requestedAt > PORTRAIT_STALE_MS) return { url, status: 'FAILED' }
  return { url, status }
}
