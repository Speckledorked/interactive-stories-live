// NPCs lie when they have something to gain by it, and can be caught.
//
// Who lies, and why:
//   A leader whose faction is crumbling says it is sound, to keep rivals off.
//   A leader puts it about that a rival is crumbling, so somebody strikes.
//   Somebody who has come to hate a player character blackens their name.
//   Somebody hiding something explains a clue away to whoever holds it.
//
// The first three travel as news and act on people as news does: leaders go
// to war on them (hearsay.ts), and people think less of whoever is slandered.
// Those with a way to know better see through it, and may say so in public.
// That is news too. Whoever was fooled turns on the liar as it reaches them.

import type { Prisma } from '@prisma/client'
import { TickContext, TickHandlerResult, WorldChange, stableHash } from './types'
import { catchLie, hear, LIE_LASTS, WITH_LIAR } from '../lies'
import { feel, regard, regardMap, STRONG_FEELING, TOO_AFRAID_TO_TALK, type RegardMap } from '../regard'
import { edgesFromFactionRows, indexTies, tiesOf } from '../tieGraph'

/** Chance a turn that somebody with a reason to lie does. */
const TELL_PCT = 6
const MOST_AT_ONCE = 5
/** Turns before somebody shown up tries it again. */
const LAY_LOW = 25
const SEE_THROUGH_PCT = 25
const RIVAL_DOUBTS_PCT = 10
const SPEAK_UP_PCT = 20
/** Turns after being shown up that word of it is still followed. */
const STILL_SPREADING = 40

const CRUMBLING = 35
const SOUND = 45

/** The news a lie put about travels as. */
const CARRIED_BY: Record<string, string> = { FACTION_WEAK: 'faction.rumor', FACTION_STRONG: 'faction.rumor', SLANDER: 'character.slander' }

const SLANDERS = [
  'sells out whoever trusts them',
  'has been taking money from both sides',
  'left their own people behind to save themselves',
  'takes the credit for what others died doing',
]

/** Pure: would news of its real stability give the lie away? */
export function contradicts(kind: string, stability: number): boolean {
  return kind === 'FACTION_WEAK' ? stability >= SOUND : kind === 'FACTION_STRONG' ? stability <= CRUMBLING : false
}

const rollFor = (turn: number, ...parts: string[]) => stableHash([turn, ...parts].join(':')) % 100

export async function tickLies(ctx: TickContext): Promise<TickHandlerResult> {
  const { db, campaignId, turnNumber } = ctx

  // roster-exempt: anybody can lie or notice one, however minor.
  const npcs = await db.nPC.findMany({
    where: { campaignId, isAlive: true },
    select: { id: true, name: true, factionId: true, factionRole: true, locationId: true },
    orderBy: { id: 'asc' },
  })
  if (npcs.length === 0) return { changes: [] }
  const byId = new Map(npcs.map((n) => [n.id, n]))
  const characters = await db.character.findMany({
    where: { campaignId, isAlive: true }, select: { id: true, name: true, relationships: true }, orderBy: { id: 'asc' },
  })
  const feelings = new Map(characters.map((c) => [c.id, { ...regardMap(c.relationships) }]))
  const moved = new Set<string>()
  const changeOfHeart = (characterId: string, npcId: string, delta: Parameters<typeof feel>[1], why: string) => {
    const map = feelings.get(characterId)
    if (!map) return
    map[npcId] = feel(map[npcId], delta, why)
    moved.add(characterId)
  }

  const lies = await db.lie.findMany({
    where: {
      campaignId,
      OR: [
        { caughtTurn: { gte: turnNumber - STILL_SPREADING } },
        { caughtTurn: null, OR: [{ turnTold: { gte: turnNumber - LIE_LASTS } }, { secretId: { not: null } }] },
      ],
    },
    include: { ...WITH_LIAR, hearers: true, secret: { select: { exposedTurn: true, knowers: { where: { suspects: false }, select: { npcId: true, characterId: true } } } } },
    orderBy: { id: 'asc' },
  })
  const changes: WorldChange[] = []
  const say = async (lie: (typeof lies)[number], hearer: { npcId: string } | { characterId: string }, how?: string) => {
    if (!ctx.dryRun) await hear(db, lie.id, hearer, turnNumber, how ? { how } : undefined)
  }

  // An event has no id until its turn is saved, so each lie finds its own here.
  const unlinked = lies.filter((l) => l.eventId === null && l.kind in CARRIED_BY)
  const theirs = unlinked.length === 0 ? [] : await db.worldEvent.findMany({
    where: { campaignId, type: { in: Object.values(CARRIED_BY) }, turnNumber: { in: unlinked.map((l) => l.turnTold) } },
    select: { id: true, turnNumber: true, targetId: true },
  })
  for (const lie of unlinked) {
    const event = theirs.find((e) => e.turnNumber === lie.turnTold && e.targetId === (lie.factionId ?? lie.characterId))
    if (!event) continue
    lie.eventId = event.id
    if (!ctx.dryRun) await db.lie.update({ where: { id: lie.id }, data: { eventId: event.id } })
  }

  // Word of the lie, and word of its being one, arriving with each person.
  const carried = lies.flatMap((l) => (l.eventId ? [l.eventId] : []))
  const events = lies.length === 0 ? [] : await db.worldEvent.findMany({
    where: { campaignId, OR: [{ id: { in: carried } }, { type: 'npc.caughtLying', newValue: { in: lies.map((l) => l.id) } }] },
    select: { id: true, type: true, newValue: true, witnesses: { select: { npcId: true, characterId: true } } },
  })
  const heardLie = new Map(events.filter((e) => e.type !== 'npc.caughtLying').map((e) => [e.id, e.witnesses]))
  const heardCaught = new Map(events.filter((e) => e.type === 'npc.caughtLying').map((e) => [e.newValue, e.witnesses]))
  const factions = await db.faction.findMany({
    where: { campaignId, isActive: true },
    select: { id: true, name: true, stability: true, leaderCharacterId: true, territories: { select: { id: true } } },
    orderBy: { id: 'asc' },
  })
  const soundness = lies.some((l) => l.factionId && l.caughtTurn === null)
    ? await db.eventWitness.findMany({
        where: {
          campaignId, npcId: { not: null }, distorted: false, turnNumber: { gte: turnNumber - LIE_LASTS },
          worldEvent: { type: 'faction.stability', targetId: { in: lies.flatMap((l) => l.factionId ?? []) } },
        },
        select: { npcId: true, worldEvent: { select: { targetId: true, newValue: true, turnNumber: true } } },
      })
    : []
  const ties = await db.npcTie.findMany({ where: { campaignId }, select: { npcAId: true, npcBId: true, type: true } })
  const tie = new Map(ties.flatMap((t) => [[`${t.npcAId} ${t.npcBId}`, t.type], [`${t.npcBId} ${t.npcAId}`, t.type]] as const))

  for (const lie of lies) {
    const heard = new Map(lie.hearers.map((h) => [h.npcId ?? h.characterId!, h.seenThrough]))

    if (lie.caughtTurn !== null) {
      for (const { npcId, characterId } of heardCaught.get(lie.id) ?? []) {
        const id = npcId ?? characterId
        if (!id || id === lie.liarId || heard.get(id)) continue
        const believed = heard.get(id) === false
        heard.set(id, true)
        await say(lie, npcId ? { npcId } : { characterId: characterId! }, 'It came out.')
        // They thought less of somebody over nothing, and know who to thank.
        if (npcId && believed && lie.kind === 'SLANDER' && lie.characterId) {
          changeOfHeart(lie.characterId, npcId, { trust: 14, tension: -5, respect: 3 }, `were lied about by ${lie.liar.name}, who had them fooled`)
        }
      }
      continue
    }

    for (const { npcId, characterId } of (lie.eventId && heardLie.get(lie.eventId)) || []) {
      const id = npcId ?? characterId
      if (!id || id === lie.liarId || heard.has(id)) continue
      if (npcId && !byId.has(npcId)) continue
      const fond = npcId && lie.characterId ? regard(feelings.get(lie.characterId)?.[npcId]) >= STRONG_FEELING : false
      heard.set(id, fond)
      await say(lie, npcId ? { npcId } : { characterId: characterId! }, fond ? 'They know better.' : undefined)
      if (npcId && !fond && lie.kind === 'SLANDER' && lie.characterId) {
        changeOfHeart(lie.characterId, npcId, { trust: -8, tension: 5 }, `heard that ${lie.claim}`)
      }
    }

    const shownUp = async (how: string) => {
      changes.push(...(await catchLie(db, lie, turnNumber, how, ctx.dryRun)))
    }
    if (lie.secret && lie.secret.exposedTurn !== null) {
      await shownUp('What it was covering for came out.')
      continue
    }
    const inOnIt = new Set((lie.secret?.knowers ?? []).map((k) => k.npcId ?? k.characterId))
    const ground = new Set(factions.find((f) => f.id === lie.factionId)?.territories.map((l) => l.id))

    for (const [id, already] of heard) {
      const npc = byId.get(id)
      const loyal = npc && ((npc.factionId !== null && npc.factionId === lie.liar.factionId) || tie.get(`${id} ${lie.liarId}`) === 'ALLY')
      let seen = already
      if (!seen) {
        const knowsBetter = inOnIt.has(id) || (npc !== undefined && lie.factionId !== null && (
          npc.factionId === lie.factionId || (npc.locationId !== null && ground.has(npc.locationId)) ||
          soundness.some((s) => s.npcId === id && s.worldEvent.targetId === lie.factionId &&
            s.worldEvent.turnNumber >= lie.turnTold && contradicts(lie.kind, Number(s.worldEvent.newValue)))
        ))
        const chance = inOnIt.has(id) ? 100 : knowsBetter ? SEE_THROUGH_PCT : npc && tie.get(`${id} ${lie.liarId}`) === 'RIVAL' ? RIVAL_DOUBTS_PCT : 0
        if (chance === 0 || rollFor(turnNumber, lie.id, id, 'doubt') >= chance) continue
        seen = true
        await say(lie, npc ? { npcId: id } : { characterId: id }, 'They had a way of knowing better.')
      }
      // A secret's keepers do not show up the lie that covers it, and nobody
      // shows up their own side.
      if (!npc || loyal || inOnIt.has(id) || rollFor(turnNumber, lie.id, id, 'speak') >= SPEAK_UP_PCT) continue
      await shownUp(`${npc.name} knew better and said so.`)
      break
    }
  }

  changes.push(...(await somebodyLies()))

  if (!ctx.dryRun) {
    for (const id of moved) {
      await db.character.update({ where: { id }, data: { relationships: feelings.get(id) as unknown as Prisma.InputJsonObject } })
    }
  }
  return { changes }

  /** At most one new lie a turn, from whoever has a reason for one. */
  async function somebodyLies(): Promise<WorldChange[]> {
    // Those told in scenes are the storyteller's, and do not use up the room.
    const open = lies.filter((l) => l.caughtTurn === null && l.kind !== 'OTHER')
    if (open.length >= MOST_AT_ONCE) return []
    const quiet = new Set(lies.filter((l) => l.caughtTurn === null || l.caughtTurn > turnNumber - LAY_LOW).map((l) => l.liarId))
    const about = new Set(open.map((l) => l.factionId ?? l.characterId))
    const willing = (npcId: string, why: string) => !quiet.has(npcId) && rollFor(turnNumber, npcId, why, 'lie') < TELL_PCT
    const origin = (npc: (typeof npcs)[number]) => ({ significant: true, importance: 'NORMAL' as const, originLocationId: npc.locationId, campaignId })

    const factionTies = indexTies(edgesFromFactionRows(await db.factionTie.findMany({
      where: { campaignId }, select: { factionAId: true, factionBId: true, type: true, since: true },
    })))
    for (const faction of factions) {
      if (faction.leaderCharacterId) continue
      const leader = npcs.find((n) => n.factionId === faction.id && n.factionRole === 'LEADER')
      if (!leader) continue
      const rivals = Object.entries(tiesOf(factionTies, faction.id)).filter(([, t]) => t.type === 'RIVAL').map(([id]) => id).sort()
      if (rivals.length === 0) continue
      if (faction.stability <= CRUMBLING && !about.has(faction.id) && willing(leader.id, 'bluff')) {
        return tellAbroad(leader, {
          kind: 'FACTION_STRONG', factionId: faction.id, claim: `${faction.name} has never been stronger.`,
          truth: `${faction.name} is close to falling apart, and ${leader.name} knows it.`, motive: 'To keep their rivals from striking while they are weak.',
        }, {
          ...origin(leader), entityType: 'FACTION', entityId: faction.id, entityName: faction.name, field: 'rumor', previousValue: '(none)', newValue: 'STRONG',
          reason: `Word is going around that ${faction.name} has never been stronger`,
        })
      }
      const mark = factions.find((f) => rivals.includes(f.id) && f.stability >= SOUND && !about.has(f.id))
      if (mark && willing(leader.id, 'undermine')) {
        return tellAbroad(leader, {
          kind: 'FACTION_WEAK', factionId: mark.id, claim: `${mark.name} is falling apart.`,
          truth: `${mark.name} is steady, and ${leader.name} knows it.`, motive: 'To have somebody else strike at their rival.',
        }, {
          ...origin(leader), entityType: 'FACTION', entityId: mark.id, entityName: mark.name, field: 'rumor', previousValue: '(none)', newValue: 'WEAK',
          reason: `Word is going around that ${mark.name} is falling apart`,
        })
      }
    }

    for (const character of characters) {
      if (about.has(character.id)) continue
      for (const [npcId, entry] of Object.entries(feelings.get(character.id) ?? ({} as RegardMap)).sort(([a], [b]) => (a < b ? -1 : 1))) {
        const npc = byId.get(npcId)
        if (!npc || regard(entry) > -STRONG_FEELING || (entry.fear ?? 0) >= TOO_AFRAID_TO_TALK || !willing(npcId, character.id)) continue
        const claim = `${character.name} ${SLANDERS[stableHash(`${npcId}:${character.id}:slander`) % SLANDERS.length]}`
        return tellAbroad(npc, {
          kind: 'SLANDER', characterId: character.id, claim: `${claim}.`, truth: `${npc.name} made it up.`,
          motive: `To turn people against ${character.name}, whom they cannot stand.`,
        }, {
          ...origin(npc), entityType: 'CHARACTER', entityId: character.id, entityName: character.name, field: 'slander', previousValue: '(none)', newValue: claim,
          reason: `Word is going around that ${claim}`,
        })
      }
    }

    const hinted = await db.secretKnower.findMany({
      where: { suspects: true, how: { not: null }, secret: { campaignId, exposedTurn: null, npc: { isAlive: true }, lies: { none: { caughtTurn: null } } } },
      select: { npcId: true, characterId: true, how: true, secret: { select: { id: true, npcId: true, content: true } } },
      orderBy: { id: 'asc' },
    })
    for (const { secret, how, ...holder } of hinted) {
      const liar = byId.get(secret.npcId!)
      if (!liar || !willing(liar.id, secret.id)) continue
      if (ctx.dryRun) return []
      const lie = await db.lie.create({
        data: {
          campaignId, liarId: liar.id, kind: 'COVER', npcId: liar.id, secretId: secret.id, turnTold: turnNumber,
          claim: `There is an innocent explanation for this: ${how}`.slice(0, 300), truth: secret.content, motive: 'To keep their secret.',
        },
      })
      await hear(db, lie.id, holder.npcId ? { npcId: holder.npcId } : { characterId: holder.characterId! }, turnNumber)
      return []
    }
    return []
  }

  async function tellAbroad(
    liar: (typeof npcs)[number],
    lie: Pick<Prisma.LieUncheckedCreateInput, 'kind' | 'factionId' | 'characterId' | 'claim' | 'truth'> & { motive: string },
    news: WorldChange
  ): Promise<WorldChange[]> {
    if (!ctx.dryRun) {
      await db.lie.create({
        data: {
          campaignId, liarId: liar.id, kind: lie.kind, factionId: lie.factionId ?? null, characterId: lie.characterId ?? null,
          claim: lie.claim, truth: lie.truth, motive: lie.motive, turnTold: turnNumber,
        },
      })
    }
    return [news]
  }
}
