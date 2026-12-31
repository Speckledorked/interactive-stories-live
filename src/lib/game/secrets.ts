// Secrets: something true that not everybody knows, and exactly who does.
//
// A secret can be known to one person, to two, or suspected from a single
// clue. It spreads one confidence at a time (tick/secretTick.ts) and through
// what happens in scenes, until it comes out. Then it is news like any other:
// each person learns it when word reaches them.
//
// THE BOUNDARY: a secret's content goes to the storyteller for a scene, and
// to a player only for what their own character has found out. Never put it in
// the world summary, an event's sentence, an NPC's description or a memory.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { WorldChange } from './tick/types'
import type { SimTurn } from './turnClock'
import { describeHold } from './leverageTerms'

type Db = Prisma.TransactionClient

export type SecretWeight = 'minor' | 'serious' | 'ruinous'
const WEIGHTS: Record<SecretWeight, number> = { minor: 1, serious: 2, ruinous: 3 }
const WEIGHT_WORDS = ['', 'minor', 'serious', 'ruinous']

export interface SecretChange {
  action: 'new' | 'learn' | 'suspect' | 'expose'
  /** The short id from the storyteller's list. */
  id?: string
  /** new: whose secret it is. */
  about?: string
  /** The secret itself, or enough of it to tell which one is meant. */
  secret?: string
  true_identity?: string
  known_by?: string[]
  weight?: SecretWeight
  /** learn/suspect: who has it now. */
  who?: string[]
  how?: string
  subject_aware?: boolean
}

const MAX_TEXT = 300
const MAX_IN_PROMPT = 14
/** Held secrets a world is topped up to in the background, and its ceiling. */
const TOPPED_UP_TO = 6
const MOST_HELD = 60
/** Turns a secret that came out is still worth mentioning to the storyteller. */
const STAYS_NEWS = 30

const tidy = (text: string | undefined, max = MAX_TEXT) => text?.replace(/\s+/g, ' ').trim().slice(0, max) || null
const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']{4,}/gu) ?? [])
export const secretRef = (id: string) => id.slice(-6)

/** Pure: how much two wordings of a secret have in common, 0 to 1. */
export function sameness(a: string, b: string): number {
  const [left, right] = [words(a), words(b)]
  const shared = [...left].filter((w) => right.has(w)).length
  return shared / Math.max(1, Math.min(left.size, right.size))
}

/** Pure: which secret a report means. By id, else by its wording. */
export function findSecret<T extends { id: string; content: string }>(secrets: T[], change: Pick<SecretChange, 'id' | 'secret'>): T | null {
  const ref = change.id?.trim()
  const byId = ref ? secrets.find((s) => s.id === ref || secretRef(s.id) === ref) : undefined
  if (byId) return byId
  if (!change.secret) return null
  const said = change.secret
  const best = secrets.map((s) => ({ s, score: sameness(s.content, said) })).sort((a, b) => b.score - a.score)[0]
  return best && best.score >= 0.5 ? best.s : null
}

type Person = { id: string; name: string }
interface Cast { npcs: Person[]; characters: Person[]; factions: Person[] }

function among(people: Person[], name: string | undefined): Person | undefined {
  const wanted = name?.trim().toLowerCase()
  return wanted ? people.find((p) => p.id === name || p.name.toLowerCase() === wanted) : undefined
}

type Knower = { characterId?: string; npcId?: string }

function whoAre(cast: Cast, names: string[] | undefined): Knower[] {
  return (names ?? []).flatMap((name): Knower[] => {
    const character = among(cast.characters, name)
    if (character) return [{ characterId: character.id }]
    const npc = among(cast.npcs, name)
    return npc ? [{ npcId: npc.id }] : []
  })
}

/** Give somebody the whole of it, or a piece. Knowing is never undone by suspecting. */
export async function tell(
  db: Db,
  secretId: string,
  knower: Knower,
  turn: number,
  what: { suspects?: boolean; how?: string | null; subjectAware?: boolean } = {}
): Promise<void> {
  const already = await db.secretKnower.findFirst({ where: { secretId, ...knower } })
  const data = { suspects: what.suspects ?? false, how: what.how ?? null, turnLearned: turn }
  if (!already) {
    await db.secretKnower.create({
      data: {
        secretId, npcId: knower.npcId ?? null, characterId: knower.characterId ?? null,
        suspects: data.suspects, how: data.how, turnLearned: turn, subjectAware: what.subjectAware ?? false,
      },
    })
  } else if (already.suspects) {
    await db.secretKnower.update({
      where: { id: already.id },
      data: data.suspects
        // One clue on top of another.
        ? { how: [...new Set([already.how, data.how].filter(Boolean))].join(' ').slice(0, MAX_TEXT * 2) || null }
        : { suspects: false, how: data.how, turnLearned: turn, subjectAware: what.subjectAware || already.subjectAware },
    })
  } else if (what.subjectAware && !already.subjectAware) {
    await db.secretKnower.update({ where: { id: already.id }, data: { subjectAware: true } })
  }
}

/** Everything a scene, the world at large or world creation reported about secrets. */
export async function applySecretChanges(
  db: Db,
  campaignId: string,
  reported: SecretChange[],
  turn: SimTurn,
  /** Who was in the scene. Offscreen may only add new ones, never about or known to a player character. */
  where: { present: string[] } | 'offscreen'
): Promise<WorldChange[]> {
  const offscreen = where === 'offscreen'
  const select = { id: true, name: true } as const
  const cast: Cast = {
    npcs: await db.nPC.findMany({ where: { campaignId }, select }),
    characters: await db.character.findMany({ where: { campaignId }, select }),
    factions: await db.faction.findMany({ where: { campaignId }, select }),
  }
  const changes: WorldChange[] = []

  for (const change of reported) {
    const held = await db.secret.findMany({ where: { campaignId, exposedTurn: null }, orderBy: { createdAt: 'asc' } })
    const how = tidy(change.how)

    if (change.action === 'new') {
      const content = tidy(change.secret)
      if (!content || held.length >= MOST_HELD) continue
      const character = among(cast.characters, change.about)
      const npc = character ? undefined : among(cast.npcs, change.about)
      const faction = character || npc ? undefined : among(cast.factions, change.about)
      const named = whoAre(cast, change.known_by)
      if (offscreen && (character || named.some((k) => k.characterId) || !(npc || faction))) continue
      const about = { npcId: npc?.id ?? null, characterId: character?.id ?? null, factionId: faction?.id ?? null }

      // The same thing said again adds whoever is newly in on it.
      const same = held.find((s) =>
        s.npcId === about.npcId && s.characterId === about.characterId && s.factionId === about.factionId && sameness(s.content, content) >= 0.6
      )
      // Left unsaid, it is theirs alone. A list is taken at its word, so
      // somebody can be the last to know a thing about themselves.
      const knowers: Knower[] = named.length > 0 ? named : npc ? [{ npcId: npc.id }] : []
      if (character && !knowers.some((k) => k.characterId === character.id)) knowers.push({ characterId: character.id })
      const secret = same ?? (await db.secret.create({
        data: {
          campaignId, npcId: about.npcId, characterId: about.characterId, factionId: about.factionId, content, trueIdentity: tidy(change.true_identity, 120),
          weight: WEIGHTS[change.weight ?? 'serious'], turnCreated: turn,
        },
      }))
      for (const knower of knowers) await tell(db, secret.id, knower, turn, { subjectAware: true })
      continue
    }

    if (offscreen) continue
    const secret = findSecret(held, change)
    if (!secret) {
      console.warn(`  ⚠️ No secret matches "${change.id ?? change.secret ?? ''}", so nothing was recorded`)
      continue
    }
    if (change.action === 'expose') {
      for (const characterId of where.present) await tell(db, secret.id, { characterId }, turn, { how, subjectAware: true })
      for (const knower of whoAre(cast, change.who)) await tell(db, secret.id, knower, turn, { how, subjectAware: true })
      changes.push(...(await exposeSecret(db, secret, turn, how)).map((c) => ({ ...c, origin: 'sceneResolution' as const })))
      continue
    }
    for (const knower of whoAre(cast, change.who)) {
      await tell(db, secret.id, knower, turn, { suspects: change.action === 'suspect', how, subjectAware: change.subject_aware })
    }
  }
  return changes
}

type Exposed = { id: string; campaignId: string; npcId: string | null; characterId: string | null; factionId: string | null; content: string; weight: number }

/**
 * It is out. The sentence that travels never says what it was: whoever hears
 * learns the secret itself through SecretKnower (tick/secretTick.ts). A
 * faction loses its footing over its own secret, or over its leader's.
 */
export async function exposeSecret(db: Db, secret: Exposed, turn: SimTurn, how: string | null, dryRun = false): Promise<WorldChange[]> {
  const select = { id: true, name: true, locationId: true } as const
  const npc = secret.npcId
    ? await db.nPC.findUnique({ where: { id: secret.npcId }, select: { ...select, factionId: true, factionRole: true } })
    : null
  const character = secret.characterId ? await db.character.findUnique({ where: { id: secret.characterId }, select }) : null
  const shakenId = secret.factionId ?? (npc?.factionRole === 'LEADER' ? npc.factionId : null)
  const shaken = shakenId ? await db.faction.findUnique({ where: { id: shakenId }, select: { id: true, name: true, stability: true, isActive: true } }) : null

  if (!dryRun) await db.secret.update({ where: { id: secret.id }, data: { exposedTurn: turn, exposedHow: how } })
  const subject = npc ?? character ?? (secret.factionId ? shaken : null)
  if (!subject) return []

  const changes: WorldChange[] = [{
    entityType: npc ? 'NPC' : character ? 'CHARACTER' : 'FACTION',
    entityId: subject.id, entityName: subject.name, campaignId: secret.campaignId,
    field: 'secretExposed', previousValue: 'hidden', newValue: secret.id,
    reason: `Something ${subject.name} was hiding came out${how ? `: ${how}` : '.'}`,
    significant: true, importance: secret.weight >= 3 ? 'MAJOR' : 'NORMAL',
    originLocationId: (npc ?? character)?.locationId ?? null,
    relatedIds: shaken && shaken.id !== subject.id ? [shaken.id] : [],
  }]
  if (shaken?.isActive) {
    const stability = Math.max(0, shaken.stability - secret.weight * (secret.factionId ? 5 : 3))
    if (stability < shaken.stability) {
      if (!dryRun) await db.faction.update({ where: { id: shaken.id }, data: { stability } })
      changes.push({
        entityType: 'FACTION', entityId: shaken.id, entityName: shaken.name, campaignId: secret.campaignId,
        field: 'stability', previousValue: shaken.stability, newValue: stability,
        reason: `Shaken by what came out about ${subject.name}.`,
        significant: true, importance: 'NORMAL', relatedIds: [subject.id],
        causes: [{ type: ['npc.secretExposed', 'faction.secretExposed'], target: [subject.id], newValue: [secret.id] }],
      })
    }
  }
  return changes
}

const FULL = {
  npc: { select: { name: true, isDiscovered: true } },
  character: { select: { name: true } },
  faction: { select: { name: true, isDiscovered: true } },
  knowers: {
    orderBy: { id: 'asc' },
    include: { npc: { select: { name: true, isAlive: true, isDiscovered: true } }, character: { select: { name: true } } },
  },
  leverage: {
    where: { status: { notIn: ['CARRIED_OUT', 'LAPSED'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: {
      holderNpc: { select: { name: true } }, holderCharacter: { select: { name: true } },
      targetNpc: { select: { name: true } }, targetCharacter: { select: { name: true } },
    },
  },
} satisfies Prisma.SecretInclude
type FullSecret = Prisma.SecretGetPayload<{ include: typeof FULL }>

/** Pure: one line of the storyteller's list. */
export function describeSecret(secret: FullSecret): string {
  const name = secret.character ? `${secret.character.name} (player character)` : secret.npc?.name ?? secret.faction?.name ?? 'nobody in particular'
  const living = secret.knowers.filter((k) => k.character || k.npc?.isAlive)
  const called = (k: FullSecret['knowers'][number]) =>
    k.character?.name ?? (k.npc!.isDiscovered ? k.npc!.name : `${k.npc!.name} (the party has not met them)`)
  const know = living.filter((k) => !k.suspects).map(called)
  const suspect = living.filter((k) => k.suspects).map((k) => `${called(k)}${k.how ? ` (${k.how})` : ''}`)
  const what = `${secret.content}${secret.trueIdentity ? ` Really: ${secret.trueIdentity}.` : ''}`
  if (secret.exposedTurn !== null) {
    return `[${secretRef(secret.id)}] About ${name}: ${what} THIS IS OUT${secret.exposedHow ? ` (${secret.exposedHow})` : ''}. Have heard so far: ${know.join(', ') || 'nobody here'}.`
  }
  // Where things stand now between each two of them.
  const holds = new Map<string, string>()
  for (const l of secret.leverage) {
    const [holder, target] = [(l.holderNpc ?? l.holderCharacter)!.name, (l.targetNpc ?? l.targetCharacter)!.name]
    if (!holds.has(holder)) holds.set(holder, describeHold(l, holder, target))
  }
  return `[${secretRef(secret.id)}] About ${name}, ${WEIGHT_WORDS[secret.weight] ?? 'serious'}: ${what} Known only to: ${know.join(', ') || 'nobody alive'}.${suspect.length > 0 ? ` Suspected by: ${suspect.join('; ')}.` : ''}${[...holds.values()].map((h) => ` ${h}`).join('')}`
}

/** The storyteller's list: whatever concerns, or is known to, somebody it is about to write. */
export async function secretsForScene(campaignId: string, here: { npcIds: string[]; characterIds: string[] }): Promise<string[]> {
  const { npcIds, characterIds } = here
  const meta = await prisma.worldMeta.findUnique({ where: { campaignId }, select: { simulationTurn: true } })
  const secrets = await prisma.secret.findMany({
    where: {
      campaignId,
      AND: [
        { OR: [{ exposedTurn: null }, { exposedTurn: { gte: (meta?.simulationTurn ?? 0) - STAYS_NEWS } }] },
        {
          OR: [
            { npcId: { in: npcIds } },
            { characterId: { in: characterIds } },
            { knowers: { some: { OR: [{ npcId: { in: npcIds } }, { characterId: { in: characterIds } }] } } },
          ],
        },
      ],
    },
    include: FULL,
    orderBy: [{ weight: 'desc' }, { id: 'asc' }],
    take: 60,
  })
  const mine = new Set(characterIds)
  // The party's own first, then what they are close to, then the rest.
  const near = (s: FullSecret) => (s.characterId && mine.has(s.characterId) ? 0 : s.knowers.some((k) => k.characterId && mine.has(k.characterId)) ? 1 : s.exposedTurn === null ? 2 : 3)
  return secrets
    // Somebody the party has never met stays out of the storyteller's hands.
    .filter((s) => near(s) < 2 || (s.npc?.isDiscovered ?? s.faction?.isDiscovered ?? true))
    .sort((a, b) => near(a) - near(b))
    .slice(0, MAX_IN_PROMPT)
    .map(describeSecret)
}

/** How many secrets the background may add, so a quiet world is never an open book. */
export async function roomForSecrets(campaignId: string): Promise<{ count: number; alreadyAbout: string[] }> {
  const held = await prisma.secret.findMany({
    where: { campaignId, exposedTurn: null, characterId: null },
    select: { npc: { select: { name: true } }, faction: { select: { name: true } } },
  })
  return {
    count: Math.max(0, Math.min(2, TOPPED_UP_TO - held.length)),
    alreadyAbout: [...new Set(held.flatMap((s) => s.npc?.name ?? s.faction?.name ?? []))],
  }
}

/** What one character has found out in full, their own included. */
export async function secretsKnownTo(characterId: string): Promise<string[]> {
  const rows = await prisma.secretKnower.findMany({
    where: { characterId, suspects: false },
    select: { secret: { select: { content: true, trueIdentity: true } } },
    orderBy: { turnLearned: 'desc' },
    take: 20,
  })
  return rows.map(({ secret }) => `${secret.content}${secret.trueIdentity ? ` (really ${secret.trueIdentity})` : ''}`)
}

export interface SecretsForPlayer {
  mine: Array<{ id: string; text: string; trueIdentity: string | null; toldTo: string[]; out: boolean; canForget: boolean }>
  known: Array<{ id: string; about: string | null; text: string; trueIdentity: string | null; how: string | null; out: boolean }>
  suspected: Array<{ id: string; about: string | null; clue: string }>
}

/**
 * What a player may see: their character's own secrets with whoever they know
 * is in on it, what they have found out, and the clues they hold. That
 * somebody has talked behind their back is not theirs to see.
 */
export async function secretsForPlayer(characterId: string): Promise<SecretsForPlayer> {
  const secrets = await prisma.secret.findMany({
    where: { OR: [{ characterId }, { knowers: { some: { characterId } } }] },
    include: FULL,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  })
  const outIds = secrets.flatMap((s) => (s.exposedTurn === null ? [] : [s.id]))
  const heard = outIds.length === 0 ? [] : await prisma.eventWitness.findMany({
    where: { characterId, worldEvent: { field: 'secretExposed', newValue: { in: outIds } } },
    select: { worldEvent: { select: { newValue: true } } },
  })
  const heardIsOut = new Set(heard.map((h) => h.worldEvent.newValue))
  const view: SecretsForPlayer = { mine: [], known: [], suspected: [] }
  for (const secret of secrets) {
    const self = secret.knowers.find((k) => k.characterId === characterId)
    // It can be out without word having reached them.
    const out = heardIsOut.has(secret.id)
    if (secret.characterId === characterId) {
      const told = secret.knowers.filter((k) => k.characterId !== characterId && k.subjectAware && !k.suspects)
      view.mine.push({
        id: secret.id, text: secret.content, trueIdentity: secret.trueIdentity,
        toldTo: told.map((k) => k.character?.name ?? k.npc!.name),
        out, canForget: told.length === 0 && !out,
      })
    } else if (self) {
      const about = secret.character?.name ?? secret.npc?.name ?? secret.faction?.name ?? null
      if (!self.suspects) view.known.push({ id: secret.id, about, text: secret.content, trueIdentity: secret.trueIdentity, how: self.how, out })
      else if (self.how) view.suspected.push({ id: secret.id, about, clue: self.how })
    }
  }
  return view
}
