// How a faction is run, as the storyteller is told it: everybody's laws, and
// for a faction a player leads, its people and what they want from them.

import type { Prisma } from '@prisma/client'
import { outOfReach } from '@/lib/game/command'
import { CAMPS, LAWS, campOf, describePetition, moodOf } from '@/lib/game/laws'
import { loyaltyOf } from '@/lib/game/rule'

const MOST_PEOPLE = 8
const MOST_OF_A_LETTER = 400
/** Turns an answered letter is still news. */
const FRESH = 3

export const RULE_FOR_PROMPT = {
  laws: { where: { turnRepealed: null }, select: { kind: true, turnEnacted: true }, take: Object.keys(LAWS).length },
  missives: { orderBy: { createdAt: 'desc' as const }, take: 3, select: { text: true, turnRead: true, answeredBy: true, answer: true } },
  matters: { where: { outcome: null }, select: { kind: true, law: true, repeal: true, npc: { select: { name: true } } }, take: 1 },
  members: {
    where: { isAlive: true, isDiscovered: true },
    select: { id: true, name: true, description: true, goals: true, disposition: true },
    orderBy: [{ importance: 'desc' as const }, { id: 'asc' as const }],
    take: MOST_PEOPLE,
  },
  warsAsAttacker: { where: { status: 'RESOLVED' }, select: { resolvedTurn: true, outcome: true, defenderFactionId: true, defender: { select: { name: true } } }, orderBy: { resolvedTurn: 'desc' as const }, take: 4 },
  warsAsDefender: { where: { status: 'RESOLVED' }, select: { resolvedTurn: true, outcome: true, attackerFactionId: true, attacker: { select: { name: true } } }, orderBy: { resolvedTurn: 'desc' as const }, take: 4 },
} satisfies Prisma.FactionInclude
type Court = Prisma.FactionGetPayload<{ include: typeof RULE_FOR_PROMPT }>

export function courtForPrompt(f: Partial<Court>, turn: number): { matter?: string; people?: string[]; cannot?: string[]; letters?: string[] } {
  const open = f.matters?.[0]
  return {
    letters: (f.missives ?? []).flatMap((l) => {
      const said = l.text.length > MOST_OF_A_LETTER ? `${l.text.slice(0, MOST_OF_A_LETTER)}…` : l.text
      if (l.turnRead === null) return [`on the road, unread: "${said}"`]
      return turn - l.turnRead <= FRESH ? [`read: "${said}" ${l.answeredBy ? `${l.answeredBy} wrote back: "${l.answer}"` : l.answer}`] : []
    }),
    matter: open && (open.kind === 'CHALLENGE'
      ? `${open.npc.name} openly means to take over as leader`
      : `${open.npc.name} asks for ${describePetition(open.law!, open.repeal)}`),
    cannot: outOfReach({ military: f.military ?? 0, laws: f.laws ?? [], warsAsAttacker: f.warsAsAttacker ?? [], warsAsDefender: f.warsAsDefender ?? [] }, turn),
    people: f.members?.map((m) => {
      const camp = CAMPS[campOf(m)]
      return `${m.name} (${moodOf(loyaltyOf(m)).toLowerCase()}, wants ${camp.wants})`
    }),
  }
}
