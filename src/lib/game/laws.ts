// What a faction can be run on, and who in it wants what.
//
// Pure and free of the database, so the page a leader rules from and the
// simulation read the same catalogue. Changing a law is ./rule.ts; what laws
// do each turn is tick/politicsTick.ts.

import type { FactionLawKind, FactionMatterOutcome } from '@prisma/client'
import { stableHash } from './tick/types'

export type Camp = 'SWORDS' | 'COFFERS' | 'COMMONS' | 'ORDER'

export const CAMPS: Record<Camp, { label: string; wants: string }> = {
  SWORDS: { label: 'The swords', wants: 'strength of arms' },
  COFFERS: { label: 'The coffers', wants: 'trade and full stores' },
  COMMONS: { label: 'The commons', wants: 'an easier life for ordinary people' },
  ORDER: { label: 'The old order', wants: 'discipline and things as they were' },
}

export interface Law {
  label: string
  /** What it does, as somebody living under it would put it. */
  does: string
  /** What somebody walking in would meet, for the storyteller. */
  here: string
  /** What it makes a crime, for judging whether an action breaks it. */
  forbids: string | null
  /** Moved every turn it stands. */
  resources: number
  stability: number
  military: number
  /** How firmly contested ground is held under it. */
  hold: number
  pleases: Camp[]
  angers: Camp[]
  /** Bringing it in strikes this one down. */
  against: FactionLawKind | null
}

export const LAWS: Record<FactionLawKind, Law> = {
  HEAVY_DUES: {
    label: 'Heavy dues', does: 'Everybody pays more. The stores fill and tempers fray.',
    here: 'Collectors are at the gate and in the market, everything costs more, and people hide what they have. Expect to be charged for coming in, trading or staying.',
    forbids: 'dodging what is owed: smuggling, lying to a collector, trading where the collectors cannot see',
    resources: 2, stability: -1, military: 0, hold: -1, pleases: ['COFFERS'], angers: ['COMMONS'], against: 'LIGHT_DUES',
  },
  LIGHT_DUES: {
    label: 'Light dues', does: 'Everybody pays less. People breathe easier and the stores run down.',
    here: 'Little is asked of anybody, stalls are busy, and public works go undone for want of money.',
    forbids: null,
    resources: -2, stability: 1, military: 0, hold: 1, pleases: ['COMMONS'], angers: ['COFFERS'], against: 'HEAVY_DUES',
  },
  CALL_TO_ARMS: {
    label: 'Call to arms', does: 'Anybody able can be made to serve. The ranks grow and the work at home goes undone.',
    here: 'Recruiters go door to door and stop able strangers in the street. Everybody fit to serve is on the rolls or explaining why not, and workshops and fields stand short of hands.',
    forbids: 'refusing, hiding from or lying to the recruiters, or helping somebody else get out of serving',
    resources: -1, stability: 0, military: 2, hold: 0, pleases: ['SWORDS'], angers: ['COMMONS'], against: null,
  },
  MARTIAL_LAW: {
    label: 'Martial law', does: 'Curfews, patrols and hard sentences. Quiet, at a price in coin and goodwill.',
    here: 'There is a curfew after dark. Patrols stop people and ask their business, weapons are taken or tied down, gatherings are broken up, and sentences are quick and hard.',
    forbids: 'drawing a weapon, fighting, going about after dark, gathering a crowd, or resisting or lying to a patrol',
    resources: -1, stability: 1, military: 0, hold: -1, pleases: ['ORDER', 'SWORDS'], angers: ['COMMONS'], against: 'OPEN_COUNCIL',
  },
  OPEN_COUNCIL: {
    label: 'Open council', does: 'Decisions are argued in the open. People feel heard, and nothing is done quickly.',
    here: 'Decisions are argued in public and anybody may stand up and speak, so everything takes time and everybody has an opinion on it.',
    forbids: null,
    resources: 0, stability: 1, military: -1, hold: 1, pleases: ['COMMONS', 'COFFERS'], angers: ['ORDER', 'SWORDS'], against: 'MARTIAL_LAW',
  },
  CLOSED_BORDERS: {
    label: 'Closed borders', does: 'Strangers are turned away, and most refugees with them. Safer, and poorer.',
    here: 'Strangers are stopped, questioned and turned back. Those already inside are watched and asked for papers or somebody to vouch for them, and foreign goods are scarce.',
    forbids: 'getting a stranger or foreign goods in or out unseen, or passing for somebody who belongs',
    resources: -1, stability: 1, military: 0, hold: 0, pleases: ['ORDER'], angers: ['COFFERS'], against: 'OPEN_BORDERS',
  },
  OPEN_BORDERS: {
    label: 'Open borders', does: 'Anybody may come and trade or stay. Coin and refugees arrive, and so does trouble.',
    here: 'The roads are full, foreign traders and newcomers are everywhere, and nobody asks who you are.',
    forbids: null,
    resources: 1, stability: -1, military: 0, hold: 0, pleases: ['COFFERS'], angers: ['ORDER'], against: 'CLOSED_BORDERS',
  },
}
export const LAW_KINDS = Object.keys(LAWS) as FactionLawKind[]
export const MOST_LAWS = 3

/** Pure: the laws somebody standing here lives with, as the storyteller is told them. */
export const lawsOnTheGround = (kinds: FactionLawKind[]): string =>
  kinds.map((kind) => `${LAWS[kind].label}. ${LAWS[kind].here}`).join(' ')

/** Pure: what the laws here make a crime. Null where nothing is. */
export function crimesHere(kinds: FactionLawKind[]): string | null {
  const crimes = kinds.flatMap((kind) => (LAWS[kind].forbids ? `${LAWS[kind].label.toLowerCase()} (${LAWS[kind].forbids})` : []))
  return crimes.length > 0 ? crimes.join('; ') : null
}

/** Somebody a faction thinks this well of is let past where others are stopped. */
const LAW_LOOKS_AWAY = 2

/** Pure: whether the law here is any trouble to them. Not to whoever makes
 *  it, nor to somebody its keepers trust. */
export const lawBinds = (characterId: string, leaderCharacterId: string | null, standing: number): boolean =>
  leaderCharacterId !== characterId && standing < LAW_LOOKS_AWAY

/** To a request, the first two; to somebody trying to take over, the rest. */
export type Answer = 'GRANT' | 'REFUSE' | 'FACE' | 'BUY_OFF' | 'CAST_OUT' | 'STEP_DOWN'

export const OUTCOMES: Record<FactionMatterOutcome, string> = {
  GRANTED: 'Granted', REFUSED: 'Refused', LAPSED: 'Never answered', HELD: 'The leader held on', OUSTED: 'The leader was thrown out',
  BOUGHT_OFF: 'Bought off', CAST_OUT: 'Cast out', STEPPED_DOWN: 'The leader stepped down',
}

const LEANINGS: Array<[Camp, RegExp]> = [
  ['SWORDS', /\b(war|warrior|soldiers?|captain|general|commander|guards?|fighter|knight|mercenary|army|enforcer|duel|conquer|weapons?|raid(er|s)?)\b/gi],
  ['COFFERS', /\b(merchant|trade[rs]?|coin|gold|wealth|money|profit|debts?|smuggl\w*|bank\w*|guild|treasur\w*|deals?|business)\b/gi],
  ['COMMONS', /\b(people|heal\w*|protect\w*|poor|free(dom)?|farmers?|villagers?|refugees?|workers?|famil(y|ies)|justice|kind\w*|feed)\b/gi],
  ['ORDER', /\b(law|priest\w*|tradition\w*|order|judge|noble\w*|temple|faith|duty|discipline\w*|heir|honou?r|rules?|elder|ancient)\b/gi],
]

/** Pure: what somebody stands for, from what is written about them. It never changes on its own. */
export function campOf(npc: { id: string; description?: string | null; goals?: string | null }): Camp {
  const text = `${npc.description ?? ''} ${npc.goals ?? ''}`
  const leanings = LEANINGS.map(([camp, words]) => ({ camp, hits: text.match(words)?.length ?? 0 }))
  const most = Math.max(...leanings.map((l) => l.hits))
  const between = leanings.filter((l) => l.hits === most)
  return between[stableHash(`${npc.id}:camp`) % between.length].camp
}

/** Pure: how a law sits with a camp. */
export const feelsAbout = (camp: Camp, kind: FactionLawKind) =>
  LAWS[kind].pleases.includes(camp) ? 1 : LAWS[kind].angers.includes(camp) ? -1 : 0

export type Mood = 'Devoted' | 'Steady' | 'Restless' | 'Disloyal'
export const moodOf = (loyalty: number): Mood =>
  loyalty >= 70 ? 'Devoted' : loyalty >= 50 ? 'Steady' : loyalty >= 35 ? 'Restless' : 'Disloyal'

/** Pure: what somebody is asking for. */
export function describePetition(law: FactionLawKind, repeal: boolean): string {
  return `${repeal ? 'an end to' : 'a law for'} ${LAWS[law].label.toLowerCase()}`
}
