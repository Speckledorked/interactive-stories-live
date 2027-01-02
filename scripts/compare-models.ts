// scripts/compare-models.ts
//
// Runs the same scenes through several narration models, using the app's real
// prompts and request path, and writes a side-by-side page for judging prose.
//
//   npm run compare:models                          default four models
//   npm run compare:models -- zai/glm-5.4 openai/gpt-5.4
//
// Needs AI_GATEWAY_API_KEY (environment or .env) and spends real money:
// about a dollar for the default run. No database access; the scenes below
// are invented.
//
// The page is blind. Models are shuffled per scene and named only in a
// collapsed key at the bottom, because knowing which one wrote a passage
// changes how it reads.

import { writeFileSync } from 'fs'
import { resolve } from 'path'
import type { AIGMRequest } from '../src/lib/ai/client'
import { AI_PRICING, isFlatPricing } from '../src/lib/ai/cost-tracker'
import { openaiFetch } from '../src/lib/ai/openaiCompat'
import { chatApiKey, chatCompletionsUrl, usingGateway } from '../src/lib/ai/provider'
import { AIGMResponseSchema } from '../src/lib/contract/schema'
import { buildSystemPrompt, buildUserPrompt } from '../src/lib/ai/scenePrompt'

const DEFAULT_MODELS = [
  'moonshotai/kimi-k3.1-pro',
  'anthropic/claude-sonnet-5.6',
  'zai/glm-5.4',
  'deepseek/deepseek-v4-pro',
]
const OUTPUT = 'model-comparison.html'

type Action = AIGMRequest['player_actions'][number]
type Character = AIGMRequest['world_summary']['characters'][number]

const KESS: Character = {
  id: 'pc-kess', name: 'Kess Varrow', description: 'A lapsed smuggler with a careful way of entering rooms.',
  appearance: 'Lean, salt-cracked hands, a burn scar under the left ear.',
  personality: 'Dry, watchful, slow to forgive herself.',
  stats: { cool: 2, hard: 0, hot: 1, sharp: 1, weird: -1 },
  backstory: 'Left her brother Ivo behind when the harbour watch raided their boat. He has not been seen since.',
  goals: 'Find out what happened to Ivo.', location: 'Saltmere',
}
const BRANN: Character = {
  id: 'pc-brann', name: 'Brann Hollis', description: 'A defrocked lamplighter who still carries the oil.',
  appearance: 'Broad, stooped, soot in the creases of his face.',
  personality: 'Gentle, stubborn, talks when he is afraid.',
  stats: { cool: -1, hard: 1, hot: 0, sharp: 1, weird: 2 },
  backstory: 'Dismissed for refusing to let the lamps on Tallow Street go dark.',
  goals: 'Keep one street lit.', location: 'Saltmere',
}

function scene(characters: Character[], intro: string, actions: Action[]): AIGMRequest {
  return {
    campaign_universe: 'Saltmere: a drowned-coast gothic fantasy of smugglers, tide-saints and bad debts',
    ai_system_prompt: 'Grounded and tense. People want things and hide them. Magic is rare, old and costly.',
    world_summary: {
      turn_number: 14,
      in_game_date: 'the 9th of Ebbmonth',
      season: 'autumn',
      characters,
      npcs: [
        { id: 'npc-odile', name: 'Odile Marsh', description: 'Harbourmaster. Counts everything twice.', goals: 'Keep her post through the inquiry', relationship: 'Wary of Kess', importance: 4, factionId: 'fac-watch' },
        { id: 'npc-tam', name: 'Tam Reddick', description: 'Fence and pawnbroker, always cold.', goals: 'Pay off the Drowned Choir', relationship: 'Owes Kess a favour', importance: 3 },
      ],
      factions: [
        { id: 'fac-watch', name: 'The Harbour Watch', goals: 'Close the smuggling routes', currentPlan: 'Searching boats at the north quay', threat_level: 'moderate', resources: 'strained', influence: 'strong' },
        { id: 'fac-choir', name: 'The Drowned Choir', goals: 'Raise what sleeps under the breakwater', currentPlan: 'Collecting names of the lost', threat_level: 'high', resources: 'hidden', influence: 'growing' },
      ],
      locations: [
        { name: 'The Tidehouse', description: 'Customs hall on stilts, its ledgers going back two centuries.', type: 'building', owner_faction_id: 'fac-watch' },
        { name: 'Tallow Street', description: 'A leaning row of chandlers and one working lamp.', type: 'street' },
      ],
      clocks: [
        { id: 'clk-choir', name: 'The Choir finds its last voice', current_ticks: 4, max_ticks: 6, description: 'They need one more name.', consequence: 'Something answers from under the breakwater.' },
      ],
      recent_timeline_events: [
        { title: 'A coat on the tide', summary: "Ivo's coat washed up at the north quay, dry on the inside.", turn_number: 13 },
      ],
    },
    current_scene_intro: intro,
    player_actions: actions,
    action_mechanics: actions.flatMap((a) =>
      a.mechanics ? [{ characterId: a.character_id, characterName: a.character_name, outcome: a.mechanics.outcome }] : []
    ) as unknown as AIGMRequest['action_mechanics'],
  }
}

function act(who: Character, text: string, mechanics?: Action['mechanics']): Action {
  return { character_name: who.name, character_id: who.id, action_text: text, mechanics }
}

const SCENES: Array<{ title: string; request: AIGMRequest }> = [
  {
    title: 'A fight going wrong (miss)',
    request: scene([KESS],
      'Two watchmen have you against the rail of the north quay. The younger one has his cudgel out. Behind you, twelve feet down, the tide is running hard between the pilings.',
      [act(KESS, "I throw my lantern at the older one's face and go for the young one's cudgel.", { move_name: 'Act Under Fire', outcome: 'miss', outcome_text: 'It goes wrong, and something is lost.' })]),
  },
  {
    title: 'A negotiation with a price (partial success)',
    request: scene([KESS],
      "Tam's shop is shuttered but the stove is lit. He has not offered you a chair. Ivo's coat lies on the counter between you, and he keeps not looking at it.",
      [act(KESS, '"You bought this off someone, Tam. I\'m calling in the favour. Who?"', { move_name: 'Call In a Debt', outcome: 'weakHit', outcome_text: 'You get it, but it costs.' })]),
  },
  {
    title: 'A clean success',
    request: scene([KESS],
      'The Tidehouse after midnight. One clerk asleep at the front desk, his candle guttering. The ledger room is past him, up a flight of old wooden stairs.',
      [act(KESS, "I go up the wall side of the stairs, find the page for the night of the raid, and read who signed for Ivo.", { move_name: 'Move Unseen', outcome: 'strongHit', outcome_text: 'You do it, cleanly.' })]),
  },
  {
    title: 'A quiet scene, no roll',
    request: scene([KESS],
      "Low water. You have come back to the slip where you used to tie up, you and Ivo. The ring is still there, rusted open. Somebody has left a cup of tea on the wall, and it is still warm.",
      [act(KESS, "I sit down next to it. I don't drink it. I say out loud what I'd have said to him.")]),
  },
  {
    title: 'Two characters, dread',
    request: scene([KESS, BRANN],
      'The last lamp on Tallow Street has gone out. In the dark, from the direction of the breakwater, people are singing. There are more voices than there are people left on the street.',
      [
        act(BRANN, "I relight it. I don't care what's coming, I'm lighting it.", { move_name: 'Defy the Dark', outcome: 'weakHit', outcome_text: 'It holds, for a price.' }),
        act(KESS, "I listen for Ivo's voice in the singing."),
      ]),
  },
]

interface Result {
  model: string
  text: string
  note: string
  seconds: number
  cost: number | null
  outputTokens: number
}

async function run(model: string, request: AIGMRequest): Promise<Result> {
  const start = Date.now()
  const base = { model, text: '', cost: null, outputTokens: 0 }
  const elapsed = () => (Date.now() - start) / 1000
  try {
    // Same body as client.ts's attemptAIGM.
    const response = await openaiFetch(chatCompletionsUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatApiKey()}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: buildSystemPrompt(request) },
          { role: 'user', content: buildUserPrompt(request) },
        ],
        temperature: 0.7,
        max_tokens: 4000,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(180_000),
    })
    if (!response.ok) {
      return { ...base, note: `HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`, seconds: elapsed() }
    }
    const data = await response.json()
    const usage = data.usage ?? {}
    const outputTokens = usage.completion_tokens ?? 0
    const price = AI_PRICING[model]
    const cost = price && !isFlatPricing(price)
      ? (usage.prompt_tokens ?? 0) * price.inputTokenPrice + outputTokens * price.outputTokenPrice
      : null
    const done = { ...base, seconds: elapsed(), cost, outputTokens }

    const content: string = data.choices?.[0]?.message?.content ?? ''
    let parsed: any
    try {
      parsed = JSON.parse(content)
    } catch {
      return { ...done, text: content, note: 'invalid JSON' }
    }
    const checked = AIGMResponseSchema.safeParse(parsed)
    const issues = checked.success ? [] : checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    return {
      ...done,
      text: String(parsed?.scene_text ?? ''),
      note: checked.success ? 'valid' : `JSON, but fails the app schema: ${issues.slice(0, 8).join('; ')}`,
    }
  } catch (error) {
    return { ...base, note: String(error).slice(0, 300), seconds: elapsed() }
  }
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function shuffle<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function render(models: string[], results: Result[][]): string {
  const letter = (i: number) => String.fromCharCode(65 + i)
  const usd = (n: number | null) => (n === null ? 'no price' : `$${n.toFixed(4)}`)
  const shuffled = results.map(shuffle)

  const scenes = SCENES.map(({ title, request }, s) => `
<section><h2>${s + 1}. ${escapeHtml(title)}</h2>
<p class="setup">${escapeHtml(request.current_scene_intro)}</p>
${request.player_actions.map((a) => `<p class="setup"><b>${escapeHtml(a.character_name)}:</b> ${escapeHtml(a.action_text)}</p>`).join('')}
<div class="grid">${shuffled[s].map((r, i) => `<article><h3>${letter(i)}</h3><div class="prose">${escapeHtml(r.text || '(no output; see the key)')}</div></article>`).join('')}</div></section>`).join('')

  const key = SCENES.map((_, s) => shuffled[s].map((r, i) =>
    `<tr><td>${s + 1}${letter(i)}</td><td>${escapeHtml(r.model)}</td><td>${r.seconds.toFixed(0)}s</td><td>${usd(r.cost)}</td><td>${r.outputTokens}</td><td>${escapeHtml(r.note)}</td></tr>`).join('')).join('')

  const totals = models.map((model, m) => {
    const mine = results.map((row) => row[m])
    const priced = mine.flatMap((r) => (r.cost === null ? [] : [r.cost]))
    const mean = priced.length ? priced.reduce((a, b) => a + b, 0) / priced.length : null
    return `<tr><td>${escapeHtml(model)}</td><td>${(mine.reduce((a, r) => a + r.seconds, 0) / mine.length).toFixed(0)}s</td><td>${usd(mean)}</td><td>${mine.filter((r) => r.note === 'valid').length}/${mine.length}</td></tr>`
  }).join('')

  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Narration model comparison</title>
<style>:root{color-scheme:light dark}body{font:16px/1.6 Georgia,serif;max-width:1500px;margin:auto;padding:1.5rem}.setup{max-width:70ch;opacity:.75}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr));gap:1rem}article{border:1px solid #8886;border-radius:6px;padding:0 1rem 1rem}.prose{white-space:pre-wrap}table{border-collapse:collapse;font:14px system-ui;margin:1rem 0}td,th{border:1px solid #8886;padding:.3rem .6rem;text-align:left}summary{cursor:pointer;font-weight:bold}</style>
<h1>Narration model comparison</h1><p>Pick a favourite in each scene before opening the key. Letters are reshuffled every scene.</p>${scenes}
<details><summary>Show the key</summary>
<table><tr><th>Model</th><th>Avg time</th><th>Avg cost per scene</th><th>Valid responses</th></tr>${totals}</table>
<table><tr><th>Option</th><th>Model</th><th>Time</th><th>Cost</th><th>Output tokens</th><th>Result</th></tr>${key}</table></details></html>`
}

async function main() {
  try {
    process.loadEnvFile('.env')
  } catch {
    // No .env file: rely on the environment.
  }
  if (!usingGateway()) {
    console.error('Set AI_GATEWAY_API_KEY first (environment or .env).')
    process.exit(1)
  }
  // Every call at once: independent requests, and one at a time takes minutes.
  const models = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_MODELS
  process.env.AI_MAX_CONCURRENT_CALLS ||= '20'

  console.log(`Running ${SCENES.length} scenes on ${models.length} models...`)
  const results = await Promise.all(SCENES.map(({ request }) => Promise.all(models.map((m) => run(m, request)))))

  writeFileSync(OUTPUT, render(models, results))
  const all = results.flat()
  const failed = all.filter((r) => !r.text)
  // Say that something failed without saying which model, so the page stays blind.
  if (failed.length) console.warn(`${failed.length} of ${all.length} calls produced no prose; details are in the key.`)
  console.log(`Spent about $${all.reduce((sum, r) => sum + (r.cost ?? 0), 0).toFixed(2)}. Open ${resolve(OUTPUT)}`)
  if (failed.length === all.length) {
    console.error(`Every call failed. First error: ${failed[0].note}`)
    process.exitCode = 1
  }
}

void main()
