// What a scene did to how a faction is run: its laws, the matter before its
// leader, and who that leader is.
//
// The storyteller reports it, and a mistake here could cost a player their
// faction, so it only counts for people who were there.

import { findPlaceNamed } from './locations'
import type { Faction, Prisma } from '@prisma/client'
import { declareWar, orderArmy, refusePeace, seekPeace, warOf } from '../command'
import { orderPact } from '../pacts'
import { resolveEntityByNameOrId } from '../entityResolution'
import { RULED, RuleError, answerMatter, changeLaw, handOver, npcLeader, type Ruled, type Ruling } from '../rule'
import type { WorldChange } from '../tick/types'
import { sceneWorldChange } from './sceneWorldEvents'
import type { FactionChange } from './factions'

export interface Refusal { characterId: string; faction: string; why: string }

export async function applyFactionRule(
  tx: Prisma.TransactionClient,
  campaignId: string,
  factionChanges: FactionChange[],
  factions: Faction[],
  turn: number,
  presentCharacterIds: string[],
  /** Filled with orders that could not be carried out, for telling whoever gave them. */
  refused: Refusal[] = []
): Promise<WorldChange[]> {
  const out: WorldChange[] = []
  for (const { faction_name_or_id, changes } of factionChanges) {
    const { law_changes, matter_answer, new_leader, war_order, pact_order, letters_recalled } = changes
    if (!law_changes?.length && !matter_answer && !new_leader && !war_order && !pact_order && !letters_recalled) continue
    const found = resolveEntityByNameOrId(factions, faction_name_or_id)
    if (found.kind !== 'found') continue
    const f = await tx.faction.findUnique({ where: { id: found.entity.id }, include: RULED })
    if (!f || !f.isActive) continue

    const leaderHere = f.leaderCharacterId !== null && presentCharacterIds.includes(f.leaderCharacterId)
    const ruling: Ruling = { db: tx, turn }
    if (letters_recalled && leaderHere) {
      await tx.factionMissive.updateMany({
        where: { factionId: f.id, turnRead: null }, data: { turnRead: turn, answer: 'You called it back before anybody opened it.' },
      })
    }
    const attempt = async (work: () => Promise<WorldChange[]>) => {
      try {
        out.push(...(await work()).map((change) => ({ ...change, origin: 'sceneResolution' as const })))
      } catch (error) {
        if (!(error instanceof RuleError)) throw error
        console.warn(`  ⚠️ ${f.name}: ${error.message}`)
        if (leaderHere) refused.push({ characterId: f.leaderCharacterId!, faction: f.name, why: error.message })
      }
    }

    if (leaderHere) {
      for (const { law, change } of law_changes ?? []) {
        // Granting a request by decree is still granting it.
        const asked = f.matters.find((m) => m.law === law && m.repeal === (change === 'REPEAL'))
        await attempt(() => (asked ? answerMatter(ruling, f, asked, 'GRANT') : changeLaw(ruling, f, law, change === 'ENACT')))
      }
      if (matter_answer && f.matters[0]) await attempt(() => answerMatter(ruling, f, f.matters[0], matter_answer))
      if (war_order) await attempt(() => carryOut(ruling, f, war_order, factions, presentCharacterIds))
      // They were asked to their face and have not said yes. Nothing is settled.
      if (pact_order && !(pact_order.action === 'OFFER' && pact_order.agreed === false)) {
        const other = resolveEntityByNameOrId(factions, pact_order.faction)
        await attempt(async () => {
          if (other.kind !== 'found') throw new RuleError(`There is no ${pact_order.faction} to swear anything to`)
          const { leaderCharacterId } = other.entity
          const couldAgree = !leaderCharacterId || presentCharacterIds.includes(leaderCharacterId)
          return orderPact(ruling, f, other.entity.id, { ...pact_order, agreed: !!pact_order.agreed && couldAgree })
        })
      }
    }

    // A player's faction does not change hands behind their back.
    if (!new_leader || (f.leaderCharacterId && !leaderHere)) continue
    const characters = await tx.character.findMany({
      where: { campaignId, isAlive: true, id: { in: presentCharacterIds } }, select: { id: true, name: true },
    })
    const character = resolveEntityByNameOrId(characters, new_leader)
    if (character.kind === 'found') {
      const { id, name } = character.entity
      if (id === f.leaderCharacterId) continue
      const before = f.leaderCharacter?.name ?? npcLeader(f)?.name ?? '(none)'
      await tx.nPC.updateMany({ where: { factionId: f.id, factionRole: 'LEADER' }, data: { factionRole: 'MEMBER' } })
      await tx.faction.update({ where: { id: f.id }, data: { leaderCharacterId: id } })
      // Whatever was put to the last leader was not put to this one.
      await tx.factionMatter.updateMany({ where: { factionId: f.id, outcome: null }, data: { outcome: 'LAPSED', turnSettled: turn } })
      out.push(sceneWorldChange(campaignId, 'FACTION', f.id, f.name, 'leadership', before, name, `${name} now leads ${f.name}`, 'MAJOR', [id]))
      continue
    }
    const npcs = await tx.nPC.findMany({ where: { campaignId, isAlive: true }, select: RULED.members.select })
    const npc = resolveEntityByNameOrId(npcs, new_leader)
    if (npc.kind !== 'found' || npc.entity.id === npcLeader(f)?.id) continue
    await attempt(async () => [await handOver(ruling, f, npc.entity, [])])
  }
  return out
}

/** A player who leads a faction gave the order out loud. */
async function carryOut(
  ruling: Ruling, f: Ruled, order: NonNullable<FactionChange['changes']['war_order']>, factions: Faction[], present: string[]
): Promise<WorldChange[]> {
  const { db } = ruling
  if (order.action === 'REFUSE_PEACE') return refusePeace(ruling, f)
  if (order.action === 'SEEK_PEACE') {
    // Asked to their face, and they have not said yes.
    if (order.agreed === false) return []
    // Only somebody who was there can have said yes for the other side.
    const war = await warOf(db, f.id)
    const them = war && (war.attackerFactionId === f.id ? war.defender : war.attacker)
    const couldAgree = !!them && (!them.leaderCharacterId || present.includes(them.leaderCharacterId))
    return seekPeace(ruling, f, !!order.agreed && couldAgree)
  }
  if (order.action === 'FOLLOW_WAR') {
    await orderArmy(ruling, f, null)
    return []
  }
  const place = order.place ? await findPlaceNamed(db, f.campaignId, order.place) : null
  if (order.action === 'MARCH') {
    if (!place) throw new RuleError(`There is no place called ${order.place ?? 'that'} to march to`)
    await orderArmy(ruling, f, place.id)
    return []
  }
  const foe = order.faction ? resolveEntityByNameOrId(factions, order.faction) : null
  if (place) return declareWar(ruling, f, { placeId: place.id, ...(foe?.kind === 'found' ? { holderId: foe.entity.id } : {}) })
  if (foe?.kind !== 'found') throw new RuleError('Nobody to go to war with was named')
  return declareWar(ruling, f, { factionId: foe.entity.id })
}
