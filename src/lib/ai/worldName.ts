// What the world a story is set in is called by the people who live in it,
// which is seldom what the story is called. One call for the life of a world,
// so it goes to the better model: the efficient one makes names up for any
// setting that is not famous (tried live on sixteen, 2026-12-31).

import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { chatApiKey } from '@/lib/ai/provider'

export interface NameRequest { title: string; universe: string; description: string; places: string[]; lore: string }

/** Pure. '' when it has no name of its own, null when that could not be read. */
export function readWorldName(raw: unknown): string | null {
  const { world: said, sure } = (raw ?? {}) as { world?: unknown; sure?: unknown }
  if (said === null || sure === false) return ''
  return typeof said === 'string' && said.trim() ? said.trim().slice(0, 60) : null
}

export async function askWorldName(request: NameRequest): Promise<string | null> {
  const apiKey = chatApiKey()
  if (!apiKey) return null
  try {
    const result = await callChatCompletion({
      apiKey, model: AI_MODELS.BACKUP, jsonMode: true, temperature: 0, maxTokens: 250,
      systemPrompt: 'You know fictional settings well and never guess. JSON only.',
      userPrompt: `What is the world, planet or plane called where these places are?

Setting: ${request.universe}
The story: "${request.title}"${request.description ? `\nAbout it: ${request.description}` : ''}
${request.places.length > 0 ? `The places: ${request.places.join(', ')}\n` : ''}${request.lore ? `\nFrom its lore:\n${request.lore}\n` : ''}
Return JSON: { "places_are_on": "one short sentence: which world the places are on, and how you know", "world": "its name", "sure": true or false }

- In many stories somebody from Earth, or another world, is brought to this one. The answer is the world they are brought TO, where the places are, never the one they came from.
- The name of the world itself, spelled as the setting spells it. Not the title of the book, game or story, and not a city or country on it. If the setting only names the continent or the known lands, that is its name.
- "Earth" only if the places themselves are on our own world.
- sure is false, and world null, if it has no name or you would be guessing.`,
    })
    if (!result.ok) {
      console.error('World name API error:', result.status)
      return null
    }
    return readWorldName(JSON.parse(result.content))
  } catch (error) {
    console.error('The world\'s name could not be worked out:', error)
    return null
  }
}
