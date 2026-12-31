// How a faction stands, written out for the player who leads it.
//
// There is nothing to press: a leader gives orders in a scene, by saying them
// (worldUpdaters/factionRule.ts), or in a letter (missives.ts). So the account
// has to name what they could do, and who would care, in passing.

import type { FactionGoal, FactionLawKind } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { warRoom, type WarRoom } from './command'
import { CAMPS, LAWS, LAW_KINDS } from './laws'
import { writeLetters } from './missives'
import { resolveWorldTurnHours } from './tick/pacing'
import { pactsForLeader } from './pacts'
import { ruleSheet, type RuleSheet } from './rule'

export interface FactionAccount {
  id: string
  name: string
  parts: Array<{ heading: string | null; lines: string[] }>
}

const GOALS: Record<FactionGoal, string> = {
  EXPAND: 'is out to take new ground', DEFEND: 'is holding on to what it has', ENRICH: 'is filling its stores',
  DESTABILIZE_RIVAL: 'is working to bring its rivals down', CONSOLIDATE: 'is mending what is fraying inside',
}
const list = (names: string[], and = 'and') => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`)
const lawNoun = (kind: FactionLawKind) => `${kind === 'CALL_TO_ARMS' ? 'a ' : kind === 'OPEN_COUNCIL' ? 'an ' : ''}${LAWS[kind].label.toLowerCase()}`

function matterLines({ matter }: RuleSheet): string[] {
  if (!matter) return []
  if (!matter.sides) return [`${matter.who} ${matter.says} They are waiting for your answer, and saying nothing is an answer too.`]
  const { withYou, withThem, undecided } = matter.sides
  const stands = [
    withYou.length > 0 ? `${list(withYou)} would stand with you.` : 'Nobody has said they would stand with you.',
    ...(withThem.length > 0 ? [`${list(withThem)} would stand with them.`] : []),
    ...(undecided.length > 0 ? [`${list(undecided)} will not say.`] : []),
  ]
  return [`${matter.who} ${matter.says} ${stands.join(' ')}`,
    'You could settle it in front of everybody, buy them off, cast them out, or step down. Leave it too long and they will settle it for you.']
}

function warLines(war: WarRoom | null): string[] {
  if (!war) return ['You are at peace, and nobody goes to war in your name but you.']
  return [
    `This is the ${/^war\b/i.test(war.name) ? war.name.replace(/^war/i, 'war') : `war of ${war.name}`}. You are fighting ${list(war.against)}${war.beside.length > 0 ? `, with ${list(war.beside)} beside you` : ''}. ${war.standing}`,
    `${war.army} ${war.orders ? `Its orders are to hold ${war.orders}, so the war goes on without it.` : 'Its orders are to join the fighting.'}`,
    ...(war.offer === 'THEIRS' ? ['They are offering you peace, with each side keeping what it holds. They are waiting for your answer.'] : []),
    ...(war.offer === 'YOURS' ? ['Your offer of peace is with them, and they have not answered.'] : []),
    ...(war.offer === 'REFUSED' ? ['They turned your last offer of peace down.'] : []),
    ...(war.yours ? [] : ['It is not your war. You could take your people home, and it would go on without you.']),
  ]
}

/** Pure. */
export function writeAccount(sheet: RuleSheet, war: WarRoom | null, letters: string[] = [], pacts: string[] = []): FactionAccount {
  const { faction, laws, people, past } = sheet
  const standing = laws.map(lawNoun)
  const camps = (Object.keys(CAMPS) as Array<keyof typeof CAMPS>).flatMap((camp) => {
    const theirs = people.filter((p) => p.camp === camp)
    if (theirs.length === 0) return []
    const open = LAW_KINDS.filter((k) => !laws.includes(k))
    const welcome = open.filter((k) => LAWS[k].pleases.includes(camp)).map(lawNoun)
    const resent = laws.filter((k) => LAWS[k].angers.includes(camp)).map(lawNoun)
    return [[
      `${list(theirs.map((p) => `${p.name} (${p.mood.toLowerCase()})`))} ${theirs.length > 1 ? 'want' : 'wants'} ${CAMPS[camp].wants}.`,
      ...(resent.length > 0 ? [`They hate living under ${list(resent)}.`] : []),
      ...(welcome.length > 0 ? [`They would welcome ${list(welcome, 'or')}.`] : []),
    ].join(' ')]
  })
  const parts = [
    { heading: null, lines: [
      `${faction.name} ${GOALS[faction.goal]}. ${standing.length > 0 ? `It lives under ${list(standing)}.` : 'You have laid down no laws.'}`,
      ...(laws.length > 0 ? [laws.map((k) => LAWS[k].does).join(' ')] : []),
    ] },
    { heading: 'Waiting on you', lines: matterLines(sheet) },
    { heading: 'War', lines: warLines(war) },
    { heading: 'What is sworn', lines: pacts },
    { heading: 'Your people', lines: camps.length > 0 ? camps : ['Nobody of note has joined you yet.'] },
    { heading: 'What has been settled', lines: past.length > 0 ? [past.map((p) => `${p.text}. ${p.outcome}.`).join(' ')] : [] },
    { heading: 'Letters', lines: letters },
  ]
  return { id: faction.id, name: faction.name, parts: parts.filter((p) => p.lines.length > 0) }
}

const LETTERS_KEPT = 5

export async function factionsLedBy(characterId: string): Promise<FactionAccount[]> {
  const led = await prisma.faction.findMany({
    where: { leaderCharacterId: characterId, isActive: true }, orderBy: { name: 'asc' },
    select: { id: true, missives: { where: { characterId }, orderBy: { createdAt: 'desc' }, take: LETTERS_KEPT }, campaign: { select: { worldMeta: { select: { simulationTurn: true, worldTurnHours: true } } } } },
  })
  return Promise.all(led.map(async ({ id, missives, campaign: { worldMeta: meta } }) => writeAccount(
    await ruleSheet(prisma, id), await warRoom(prisma, id), writeLetters(missives, meta?.simulationTurn ?? 0, resolveWorldTurnHours(meta)),
    await pactsForLeader(prisma, id, meta?.simulationTurn ?? 0)
  )))
}
