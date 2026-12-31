// The world somebody who is not from here is from, and the places on it that
// anybody from there could name. One call. What it gives back is checked
// here; null means it could not be read.

import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { chatApiKey } from '@/lib/ai/provider'
import { TERRAINS, type Terrain } from '@/lib/game/worldMap/geography'

export interface HomeRequest {
  title: string
  /** What the story's own world is called, if it is known. */
  ownName?: string | null
  universe: string
  description: string
  character: { name: string; homeland: string | null; backstory: string | null; description: string | null; startsAt: string | null }
  /** Other worlds already on the map, with the places known on each. */
  worlds: Array<{ name: string; places: Array<{ name: string; x: number; y: number }> }>
}
export interface HomePlace {
  name: string
  description: string
  type: string | null
  x: number
  y: number
  landmass: string | null
  region: string | null
  terrain: Terrain | null
  population: number
}
/** `world` is null for somebody who is from this one after all. */
export interface HomeSketch { world: string | null; places: HomePlace[]; startsThere: boolean }

/** How many places anybody could name of the world they grew up on. */
const MOST = 12
const PEOPLE = { village: 400, town: 8_000, city: 300_000, metropolis: 5_000_000 } as const
const text = (v: unknown, most = 60): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, most) : null)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Pure. */
export function readHome(raw: unknown, request: Pick<HomeRequest, 'title' | 'worlds' | 'ownName'> & { character?: { startsAt: string | null } }): HomeSketch | null {
  const r = raw as { world?: unknown; places?: unknown; starts_there?: unknown } | null
  if (!r || typeof r !== 'object' || !('world' in r)) return null
  const said = text(r.world)
  if (!said || same(said, request.title) || same(said, request.ownName ?? '')) return { world: null, places: [], startsThere: false }
  const startsThere = r.starts_there === true
  // Where the story finds them is not at home, unless it says so.
  const seen = new Set<string>(!startsThere && request.character?.startsAt ? [request.character.startsAt.toLowerCase()] : [])
  const places = (Array.isArray(r.places) ? r.places : []).flatMap((p: any): HomePlace[] => {
    const name = text(p?.name, 120), description = text(p?.description, 300)
    const [x, y] = [p?.x, p?.y]
    if (!name || !description || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y) || seen.has(name.toLowerCase())) return []
    seen.add(name.toLowerCase())
    const at = (v: number) => Math.min(100, Math.max(0, v))
    return [{
      name, description, type: text(p.location_type, 40), x: at(x), y: at(y), landmass: text(p.landmass), region: text(p.region),
      terrain: TERRAINS.find((t) => t === p.terrain) ?? null,
      population: PEOPLE[p.size as keyof typeof PEOPLE] ?? PEOPLE.town,
    }]
  }).slice(0, MOST)
  if (places.length === 0) return null
  return { world: request.worlds.find((w) => same(w.name, said))?.name ?? said, places, startsThere }
}

export async function sketchHome(request: HomeRequest): Promise<HomeSketch | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null
  const { character: who } = request
  const prompt = `A character in this story is an outsider: somebody who did not grow up in the world it is set in. Work out where they are from and draw the map of it as data.

The story's own setting: ${request.universe}
${request.ownName ? `The world it is set on: ${request.ownName}
` : ''}The story: "${request.title}"${request.description ? `\nAbout it: ${request.description}` : ''}

The character: ${who.name}
${who.homeland ? `They say they are from: ${who.homeland}\n` : ''}${who.description ? `Who they are: ${who.description}\n` : ''}${who.backstory ? `Their past: ${who.backstory}\n` : ''}${who.startsAt ? `The story finds them at: ${who.startsAt}\n` : ''}
${request.worlds.map((w) => `Already drawn, the world called "${w.name}": ${w.places.map((p) => `${p.name} [x ${p.x}, y ${p.y}]`).join(', ')}`).join('\n')}

Return JSON:
{
  "world": "the name of their world, planet or plane (such as Earth), or null if they are from the story's own world after all and only a stranger to its ways",
  "starts_there": true only if where the story finds them is on that world,
  "places": [
    {
      "name": "...", "x": 0-100, "y": 0-100,
      "landmass": "the continent or island it is on", "region": "the country or part of that land",
      "terrain": "one of: ${TERRAINS.join(' | ')}",
      "location_type": "city | town | village | ...",
      "size": "village | town | city | metropolis",
      "description": "1 sentence: what anybody from there would say of it"
    }
  ]
}

- Go by what is said about the character. If that does not say, use the world outsiders in this setting usually come from.
- places: 8 to ${MOST} settlements that anybody from that world could name. Always every one named in the character's past and the place they say they are from, then two or three others near their home, and the rest the best known on each of the other continents, so the map covers the whole world.
- x runs west to east and y runs NORTH TO SOUTH, so 0,0 is the north-west corner. For a real or known world, put everything where its real map has it.
- For a world already drawn, use its name exactly, keep to the same positions, and list only places it does not have yet, plus one it has if there is nothing to add.
- Nothing secret, and nothing that is on the story's own world.`

  try {
    const result = await callChatCompletion({
      apiKey, model: AI_MODELS.EFFICIENT, jsonMode: true, temperature: 0.3, maxTokens: 3000,
      systemPrompt: 'You are a careful cartographer. You put places where they are. JSON only.', userPrompt: prompt,
    })
    if (!result.ok) {
      console.error('Home world API error:', result.status)
      return null
    }
    return readHome(JSON.parse(result.content), request)
  } catch (error) {
    console.error('Where they come from could not be worked out:', error)
    return null
  }
}
