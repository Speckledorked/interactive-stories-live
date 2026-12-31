// Which pages of a wiki to bring in first.
//
// A world stands on its places, its powers, its rules, its past and its main
// people, and a wiki says which of its pages those are: by the categories it
// files them under, by what its front page points at, and by how many other
// pages lead to them. Those come in first, a few of each kind at a time, so
// an import that is only part done already holds a bit of everything.

import type { WikiCategorySummary, WikiPageSummary } from './mediaWikiClient'
import { fetchFrontPageLinks, fetchMostLinked, listCategories, listPagesInCategories } from './mediaWikiClient'

export const LORE_KINDS = ['world', 'place', 'faction', 'rule', 'history', 'person'] as const
export type LoreKind = (typeof LORE_KINDS)[number]

/** How the essentials are split when a wiki has plenty of every kind. */
const SHARE: Record<LoreKind, number> = { world: 1, place: 5, faction: 4, rule: 3, history: 2, person: 4 }
/** A page filed as two kinds is the first of these that fits: "House Stark"
 *  holds its members' pages too, and they are people. */
const DECIDES: LoreKind[] = ['person', 'place', 'faction', 'rule', 'history']

const HEADS: Record<Exclude<LoreKind, 'world'>, string> = {
  person: 'characters people individuals males females men women humans protagonists antagonists villains heroes royalty',
  place: 'locations places cities towns villages settlements regions countries kingdoms nations continents planets worlds realms lands islands castles fortresses strongholds landmarks territories provinces areas zones districts geography capitals dungeons forests mountains rivers seas',
  faction: 'organizations organisations factions groups guilds houses clans families orders armies military governments tribes gangs corporations companies alliances cults empires',
  rule: 'magic powers abilities races species religions religion deities gods technology laws culture cultures concepts terminology lore classes languages elements cosmology politics',
  history: 'history events wars battles timeline timelines eras ages conflicts',
}
const KIND_OF = new Map(Object.entries(HEADS).flatMap(([kind, words]) => words.split(' ').map((w) => [w, kind as LoreKind] as const)))

const OVERVIEW = /^(the )?(world|universe|setting|geography|maps?|history|timeline|magic( system)?|religions?|culture|calendar|politics|government|races|species|factions|organi[sz]ations|locations|kingdoms|nations)( of .+)?$/i
/** What people here are made of and can learn. The attributes and abilities on
 *  every character sheet come from these, however short the page. */
export const ATTRIBUTE_PAGE = /^(the )?((character|primary|main|core|base|basic|physical|mental|player|combat) )?(attributes?|stats?|characteristics|ability scores|parameters|status( window| screen| page)?)( system| points?)?( \(.+\))?$/i
export const POWER_PAGE = /^(the )?((magic(al)?|power|skill|class|rank(ing)?|cultivation|combat|martial|essence|special|racial) )?(magic|powers?|abilit(y|ies)|skills?|spells?|techniques?|arts?|essences?|classes|ranks?|cultivation|disciplines?|schools of magic|runes?|rituals?|talents?|traits?|quirks?|gifts?|systems?|auras?|awakening stones?)( system)?( list)?$/i
/** Pages about the work, or parts of other pages. */
const ASIDE = /^(list of|index of|gallery|episode|chapter|season|volume)\b|\/|\((disambiguation|episode|chapter|actor|actress|soundtrack|film|season \d+)\)$/i

/** What kind of page a category holds, by its head noun: "Cities in the
 *  North" are cities, "Characters by location" are characters, and
 *  "Location images" are images. */
export function categoryKind(title: string): LoreKind | null {
  const head = title.replace(/_/g, ' ').toLowerCase().split(/ (?:by|in|of|from|on|at|with) | \(/)[0].trim()
  return KIND_OF.get(head.split(/[\s/]+/).pop() ?? '') ?? null
}

export interface Essentials { order: string[]; kinds: Record<string, LoreKind> }

/** Pure. The order to bring pages in, and what kind each essential one is. */
export function rankPages(
  pages: WikiPageSummary[],
  filed: Partial<Record<LoreKind, Set<string>>>,
  links: Map<string, number>,
  front: Set<string>,
  room: number
): Essentials {
  const weight = new Map(pages.map((p) => [
    p.title,
    3 * Math.log2(1 + (links.get(p.title) ?? 0)) + Math.log2(1 + p.length) + (front.has(p.title) ? 6 : 0) - (ASIDE.test(p.title) ? 20 : 0),
  ]))
  const best = [...pages].sort((a, b) => weight.get(b.title)! - weight.get(a.title)! || b.length - a.length).map((p) => p.title)

  const queues = new Map<LoreKind, string[]>()
  for (const title of best) {
    if (ASIDE.test(title)) continue
    const kind = OVERVIEW.test(title) || ATTRIBUTE_PAGE.test(title) || POWER_PAGE.test(title) ? 'world' : DECIDES.find((k) => filed[k]?.has(title))
    if (kind) queues.set(kind, [...(queues.get(kind) ?? []), title])
  }

  const kinds: Record<string, LoreKind> = {}
  const order: string[] = []
  const taken = new Map<LoreKind, number>()
  while (order.length < room) {
    const open = LORE_KINDS.filter((k) => (queues.get(k)?.length ?? 0) > (taken.get(k) ?? 0))
    if (open.length === 0) break
    // Whichever kind is furthest behind its share goes next.
    const kind = open.reduce((a, b) => ((taken.get(b) ?? 0) / SHARE[b] < (taken.get(a) ?? 0) / SHARE[a] ? b : a))
    const title = queues.get(kind)![taken.get(kind) ?? 0]
    taken.set(kind, (taken.get(kind) ?? 0) + 1)
    kinds[title] = kind
    order.push(title)
  }
  return { order: [...order, ...best.filter((t) => !Object.hasOwn(kinds, t))], kinds }
}

const CATEGORIES_PER_KIND = 5
const WALK = { pages: 4000, categories: 40 }

/** The categories that best stand for a kind: the plain ones first
 *  ("Locations"), then the biggest. */
export function pickCategories(all: WikiCategorySummary[], kind: LoreKind): string[] {
  const plain = (c: WikiCategorySummary) => (c.title.includes(' ') ? 0 : 1)
  return all
    .filter((c) => c.pageCount > 0 && categoryKind(c.title) === kind)
    .sort((a, b) => plain(b) - plain(a) || b.pageCount - a.pageCount)
    .slice(0, CATEGORIES_PER_KIND)
    .map((c) => c.title)
}

/**
 * Ask the wiki what matters on it, then rank. Each question is asked on its
 * own: a wiki that will not answer one still gets the benefit of the rest,
 * and one that answers none falls back to its longest pages.
 */
export async function planEssentials(apiBase: string, pages: WikiPageSummary[], excluded: string[], room: number): Promise<Essentials> {
  const ask = async <T>(what: string, question: Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await question
    } catch (error) {
      console.error(`Lore import: ${what} could not be read, carrying on without it:`, error)
      return otherwise
    }
  }
  const [links, front, categories] = await Promise.all([
    ask('most linked pages', fetchMostLinked(apiBase), new Map<string, number>()),
    ask('front page', fetchFrontPageLinks(apiBase), new Set<string>()),
    ask('categories', listCategories(apiBase), [] as WikiCategorySummary[]),
  ])
  const shut = new Set(excluded.map((c) => c.toLowerCase()))
  const open = categories.filter((c) => !shut.has(c.title.toLowerCase()))
  const filed: Partial<Record<LoreKind, Set<string>>> = {}
  for (const kind of DECIDES) {
    const mine = pickCategories(open, kind)
    if (mine.length === 0) continue
    // Never down into a category that plainly holds something else.
    const others = categories.filter((c) => { const k = categoryKind(c.title); return k !== null && k !== kind }).map((c) => c.title)
    const found = await ask(`${kind} pages`, listPagesInCategories(apiBase, mine, [...excluded, ...others], WALK.pages, WALK.categories), [])
    filed[kind] = new Set(found.map((p) => p.title))
  }
  return rankPages(pages, filed, links, front, room)
}
