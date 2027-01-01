// What a character digs up between scenes, kept as real secrets.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { applySecretChanges, findSecret, secretRef } from '@/lib/game/secrets'
import type { SimTurn } from '@/lib/game/turnClock'

const MOST_OFFERED = 8
const MOST_FOUND = 2

export interface Findable { id: string; content: string; about: string | null }
export interface Found { id?: string; about?: string; secret: string; certain: boolean; how?: string }

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/** Pure. What the model says they found, in whatever shape it said it. */
export function parseFound(outcomes: unknown): Found[] {
  const said = (outcomes as { knowledge?: { secretsUncovered?: unknown } } | null)?.knowledge?.secretsUncovered
  if (!Array.isArray(said)) return []
  return said.flatMap((raw): Found[] => {
    if (typeof raw === 'string') return raw.trim() ? [{ secret: raw.trim(), certain: true }] : []
    const r = (raw ?? {}) as Record<string, unknown>
    const [secret, id] = [text(r.secret), text(r.id)?.replace(/[[\]]/g, '')]
    return secret || id ? [{ id, about: text(r.about), secret: secret ?? '', certain: r.certain !== false, how: text(r.how) }] : []
  }).slice(0, MOST_FOUND)
}

/** Secrets held by or about whoever this could have turned up: people of the place, or anybody the work names. */
export async function findableSecrets(character: { id: string; campaignId: string; locationId: string | null }, work: string): Promise<Findable[]> {
  const secrets = await prisma.secret.findMany({
    where: {
      campaignId: character.campaignId, exposedTurn: null,
      // Another player's secret is theirs to keep.
      characterId: null, knowers: { none: { characterId: character.id, suspects: false } },
    },
    include: {
      npc: { select: { name: true, isDiscovered: true, locationId: true } }, faction: { select: { name: true, isDiscovered: true } },
    },
    orderBy: [{ weight: 'asc' }, { id: 'asc' }], take: 60,
  })
  const said = work.toLowerCase()
  const named = (name: string) => name.toLowerCase().split(/\s+/).some((part) => part.length > 3 && said.includes(part))
  return secrets.flatMap((s): Findable[] => {
    const about = s.npc ?? s.faction
    // Nobody turns up a stranger's.
    if (about && !about.isDiscovered) return []
    const near = !!s.npc?.locationId && s.npc.locationId === character.locationId
    return near || (about && named(about.name)) ? [{ id: s.id, content: s.content, about: about?.name ?? null }] : []
  }).slice(0, MOST_OFFERED)
}

export const describeFindable = (secrets: Findable[]): string[] =>
  secrets.map((s) => `[${secretRef(s.id)}]${s.about ? ` About ${s.about}:` : ''} ${s.content}`)

/** Write down what was found. Whoever it is about does not know it was. */
export async function keepFound(db: Prisma.TransactionClient, character: { id: string; name: string; campaignId: string }, found: Found[], offered: Findable[], turn: SimTurn): Promise<void> {
  for (const f of found) {
    const known = findSecret(offered, { id: f.id, secret: f.secret })
    if (!known && !f.secret) continue
    if (f.about && f.about.toLowerCase() === character.name.toLowerCase()) continue
    const finding = { action: f.certain ? 'learn' as const : 'suspect' as const, who: [character.id], how: f.how, subject_aware: false }
    await applySecretChanges(db, character.campaignId, known
      ? [{ ...finding, id: known.id }]
      : [{ action: 'new', about: f.about, secret: f.secret, known_by: f.about ? [f.about] : [] }, { ...finding, secret: f.secret }],
    turn, { present: [] })
  }
}
