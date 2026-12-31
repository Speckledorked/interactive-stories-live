// Reads a world's geography out of what is written about it: where each place
// lies, what land and region it is in, what the ground is like, and the seas
// between. One call. What it gives back is checked here and turned into spots
// by game/worldMap/geography.ts; null means it could not be read, and the map
// falls back to being laid out from the roads.
//
// It goes to the better model: this is done about once for a world, and the
// efficient one mislays places in worlds with a map of their own (tried live
// on One Piece and Naruto, 2026-12-31).

import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { chatApiKey } from '@/lib/ai/provider'
import { HEADINGS, TERRAINS, type Heading, type Terrain } from '@/lib/game/worldMap/geography'

export interface GeographyRequest {
  title: string
  description: string
  universe: string
  places: Array<{ name: string; description: string | null; type: string | null; x: number | null; y: number | null }>
  factions: string[]
  /** What the lore says of places, by the title of the page it is on. */
  pages: Array<{ title: string; content: string }>
  /** Other worlds already known of, by name. */
  worlds?: string[]
  /** What this one is called, if that is known. */
  ownName?: string | null
  /** How many more places to put on the map. */
  more: number
}

export interface SketchedPlace {
  name: string
  x: number | null
  y: number | null
  /** The other world it is on, if it is not on this one at all. */
  world: string | null
  landmass: string | null
  region: string | null
  terrain: Terrain | null
  bearings: Array<{ is: Heading; of: string }>
}
export interface AddedPlace extends SketchedPlace { description: string; type: string | null; owner: string | null }
export interface SketchedGeography {
  places: SketchedPlace[]
  added: AddedPlace[]
  seas: Array<{ name: string; x: number; y: number }>
}

const NAME = 60
const text = (v: unknown, most = NAME): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, most) : null)
const spot = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : null)
const key = (name: string) => name.trim().toLowerCase()

/** Pure. Drops whatever does not hold up: names nobody gave it, directions
 *  to nowhere, ground there is no such kind of. */
export function readGeography(raw: unknown, request: Pick<GeographyRequest, 'places' | 'pages' | 'more' | 'factions'> & { worlds?: string[]; title?: string; ownName?: string | null }): SketchedGeography | null {
  const r = raw as { places?: unknown; seas?: unknown } | null
  if (!Array.isArray(r?.places)) return null
  const known = new Map(request.places.map((p) => [key(p.name), p.name]))
  // With lore to go by, a new place has to be one the lore has a page for.
  const titles = request.pages.length > 0 ? new Map(request.pages.map((p) => [key(p.title), p.title])) : null
  const powers = new Map(request.factions.map((f) => [key(f), f]))

  const rows = new Map<string, { name: string; isNew: boolean; row: Record<string, unknown> }>()
  let added = 0
  for (const row of r.places as Array<Record<string, unknown> | null>) {
    const said = text(row?.name, 120)
    if (!row || !said || rows.has(key(said))) continue
    const name = known.get(key(said))
    if (name) { rows.set(key(name), { name, isNew: false, row }); continue }
    const fresh = titles ? titles.get(key(said)) : said
    if (!fresh || added >= request.more || !text(row.description, 400)) continue
    added++
    rows.set(key(fresh), { name: fresh, isNew: true, row })
  }
  if (rows.size === 0) return null

  const sketched = ({ name, row }: { name: string; row: Record<string, unknown> }): SketchedPlace => {
    const x = spot(row.x), y = spot(row.y)
    return {
      name,
      x: y === null ? null : x,
      y: x === null ? null : y,
      world: worldNamed(text(row.world)),
      landmass: text(row.landmass),
      region: text(row.region),
      terrain: TERRAINS.find((t) => t === row.terrain) ?? null,
      bearings: (Array.isArray(row.directions) ? row.directions : []).flatMap((d: any) => {
        const of = rows.get(key(String(d?.of ?? '')))?.name
        const is = HEADINGS.find((h) => h === d?.is)
        return of && is && of !== name ? [{ is, of }] : []
      }),
    }
  }
  const worldNamed = (said: string | null) =>
    !said || [request.title, request.ownName].some((own) => key(own ?? '') === key(said)) ? null : request.worlds?.find((w) => key(w) === key(said)) ?? said
  const found = [...rows.values()]
  // Everything on "another" world means that one is the story's own.
  const elsewhere = found.filter((e) => worldNamed(text(e.row.world))).length
  if (elsewhere * 2 >= found.length) for (const e of found) delete e.row.world
  const all = found.filter((e) => !e.isNew || !e.row.world)
  return {
    places: all.filter((e) => !e.isNew).map(sketched),
    added: all.filter((e) => e.isNew).map((e) => ({
      ...sketched(e), description: text(e.row.description, 400)!, type: text(e.row.location_type, 40),
      owner: powers.get(key(String(e.row.owner_faction_name ?? ''))) ?? null,
    })),
    seas: (Array.isArray(r.seas) ? r.seas : []).flatMap((s: any) => {
      const name = text(s?.name), x = spot(s?.x), y = spot(s?.y)
      return name && x !== null && y !== null ? [{ name, x, y }] : []
    }).slice(0, 8),
  }
}

export async function sketchGeography(request: GeographyRequest): Promise<SketchedGeography | null> {
  const apiKey = chatApiKey()
  if (!apiKey || request.places.length + request.more === 0) return null
  const lore = request.pages.length > 0
  const settled = request.places.some((p) => p.x !== null)

  const prompt = `Draw the map of this world as data.

Universe: ${request.universe}
${request.ownName ? `The world it is set on: ${request.ownName}\nThe story: ` : 'World: '}"${request.title}"${request.description ? `\nAbout it: ${request.description}` : ''}

Places that must be on it:
${request.places.map((p) => `- ${p.name}${p.type ? ` (${p.type})` : ''}${p.x !== null && p.y !== null ? ` [fixed at x ${p.x}, y ${p.y}]` : ''}${p.description ? `: ${p.description}` : ''}`).join('\n') || '- none yet'}
${request.factions.length > 0 ? `\nFactions: ${request.factions.join(', ')}\n` : ''}${lore ? `\nWhat the lore says of its places, one page each:\n${request.pages.map((p) => `### ${p.title}\n${p.content}`).join('\n\n')}\n` : ''}
Return JSON:
{
  "places": [
    {
      "name": "exact name",
      "x": 0-100, "y": 0-100,
      "world": "ONLY for a place on another world, planet or plane altogether from the one this story is set in: the name of that world",
      "landmass": "the continent, island or planet it is on",
      "region": "the part of that land it is in",
      "terrain": "one of: ${TERRAINS.join(' | ')}",
      "directions": [{ "is": "one of: ${HEADINGS.join(' | ')}", "of": "exact name of another place here" }],
      "description": "ONLY for a place not in the list above. 1 sentence: what it is and why it matters",
      "location_type": "ONLY for a place not in the list above",
      "owner_faction_name": "ONLY for a place not in the list above, and only if one of the factions named above holds it"
    }
  ],
  "seas": [{ "name": "...", "x": 0-100, "y": 0-100 }]
}

- x runs west to east and y runs NORTH TO SOUTH, so 0,0 is the north-west corner. Use the whole of it.
- Include every place that must be on the map, by its exact name.${settled ? ' Those with fixed positions stay where they are; place the others around them.' : ''}
- ${request.more === 0
    ? 'Add no other places.'
    : lore
      ? `Add up to ${request.more} more: the places that matter most in this world and are spread across it. Only places that have a page above, by the page's exact title. Places people live, rule or fight over, not whole continents, regions, seas or single rooms.`
      : `Add up to ${request.more} more that belong in this world and are spread across it, with names of their own.`}
- If this is a world whose real map you know, put everything where that map has it. ${lore ? 'What the pages say comes first wherever they say something.' : ''}
- Places on another world have a map to themselves: 0-100 of their own, by that world's real geography. Leave "world" out for every place on this one, and add no places on others.${request.worlds?.length ? ` Other worlds known of: ${request.worlds.join(', ')}.` : ''}
- directions: ${lore ? 'only what the pages actually say or plainly mean ("on the northern border of", "a day east of"). Leave it empty where they say nothing.' : 'leave it empty.'}
- landmass and region: use this world's own names, spelled the same way each time. Two places share a landmass only if you could walk between them. Leave region out if it has no name.
- seas: named waters only, placed in open water. An empty list is fine.`

  try {
    const result = await callChatCompletion({
      apiKey,
      model: AI_MODELS.BACKUP,
      systemPrompt: 'You are a careful cartographer of fictional worlds. You put places where their source puts them. JSON only.',
      userPrompt: prompt,
      temperature: 0.3,
      maxTokens: 6000,
      jsonMode: true,
    })
    if (!result.ok) {
      console.error('World geography API error:', result.status)
      return null
    }
    return readGeography(JSON.parse(result.content), request)
  } catch (error) {
    console.error('World geography could not be read:', error)
    return null
  }
}
