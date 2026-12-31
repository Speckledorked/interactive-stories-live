// How a faction is run, as the storyteller is told it: everybody's laws, and
// for a faction a player leads, its people and what they want from them.

import type { Prisma } from '@prisma/client'
import { outOfReach } from '@/lib/game/command'
import { CAMPS, LAWS, campOf, describePetition, moodOf } from '@/lib/game/laws'
import { loyaltyOf } from '@/lib/game/rule'

const MOST_PEOPLE = 8

export const RULE_FOR_PROMPT = {
  laws: { where: { turnRepealed: null }, select: { kind: true, turnEnacted: true }, take: Object.keys(LAWS).length },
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

export function courtForPrompt(f: Partial<Court>, turn: number): { matter?: string; people?: string[]; cannot?: string[] } {
  const open = f.matters?.[0]
  return {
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
