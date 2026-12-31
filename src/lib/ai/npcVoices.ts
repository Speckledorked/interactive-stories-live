// Gives a voice to whoever a scene showed to be without one.
//
// Runs after a scene is resolved and saved. Whoever the scene named goes
// first, then the people who matter most, so a world from before voices has
// them within a few scenes. Fails open: they are asked for again next time.

import { prisma } from '@/lib/prisma'
import { isNamedIn, tidyVoice, VOICE_BRIEF } from '@/lib/game/voices'
import { callChatCompletion } from './chatCompletion'
import { AI_MODELS } from './models'
import { recordAICost, estimateTokenCount } from './cost-tracker'
import { chatApiKey } from './provider'

const AT_ONCE = 8
const NOTABLE = 3
const SYSTEM = 'You are a dialogue coach for a tabletop roleplaying game. You make every speaker distinct. JSON only.'

interface Voiceless { id: string; name: string; description: string | null; goals: string | null }

export function buildVoicesPrompt(universe: string | null, sceneText: string, people: Voiceless[], taken: string[]): string {
  return `Setting: ${universe || 'original'}

THE LATEST SCENE:
${sceneText || '(none: go by who they are)'}

GIVE A VOICE TO:
${people.map((p) => `- ${p.name}${p.description ? `: ${p.description}` : ''}${p.goals ? ` Wants: ${p.goals}` : ''}`).join('\n')}
${taken.length > 0 ? `\nALREADY TAKEN (nobody new may sound like these):\n${taken.map((t) => `- ${t}`).join('\n')}\n` : ''}
For each person, write ${VOICE_BRIEF}.
- If they spoke in the scene, describe how they already sound there.
- If this setting is a known work and they are a character from it, describe how they speak in it.
- Otherwise let their work, standing and temper decide. Make them differ from one another in length and pace, not only in mood.
- Describe only the way they speak. Never mention a secret, a plan or anything the scene does not show.

Return {"voices": [{"name": "exact name from the list", "voice": "Short, dropped sentences, as if each word costs coin. Talks about people in terms of livestock. Answers a hard question with the price of something."}]}`
}

/** Pure: a usable voice for each person asked about. */
export function parseVoices(raw: unknown, people: Voiceless[]): Array<{ id: string; voice: string }> {
  const list = (raw as { voices?: unknown } | null)?.voices
  if (!Array.isArray(list)) return []
  return people.flatMap(({ id, name }) => {
    const voice = tidyVoice(list.find((v) => typeof v?.name === 'string' && v.name.trim().toLowerCase() === name.toLowerCase())?.voice)
    return voice ? [{ id, voice }] : []
  })
}

/** With no scene, whoever matters most goes first. */
export async function giveVoices(campaignId: string, sceneText: string): Promise<{ asked: number; answered: number }> {
  const apiKey = chatApiKey()
  if (!apiKey) return { asked: 0, answered: 0 }
  const cast = await prisma.nPC.findMany({
    where: { campaignId, isAlive: true },
    select: { id: true, name: true, description: true, goals: true, importance: true, voice: true },
    orderBy: [{ importance: 'desc' }, { createdAt: 'asc' }],
    take: 500,
  })
  const without = cast.filter((n) => !n.voice)
  const named = without.filter((n) => isNamedIn(n.name, sceneText))
  const people = [...named, ...without.filter((n) => n.importance >= NOTABLE && !named.includes(n))].slice(0, AT_ONCE)
  if (people.length === 0) return { asked: 0, answered: 0 }

  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { universe: true } })
  const taken = cast.filter((n) => n.voice).slice(0, 12).map((n) => `${n.name}: ${n.voice}`)
  const userPrompt = buildVoicesPrompt(campaign?.universe ?? null, sceneText, people, taken)
  const startTime = Date.now()
  const result = await callChatCompletion({
    apiKey, model: AI_MODELS.EFFICIENT, systemPrompt: SYSTEM, userPrompt, temperature: 0.9, maxTokens: 1200, jsonMode: true,
  })
  if (!result.ok) return { asked: people.length, answered: 0 }
  await recordAICost({
    campaignId,
    model: AI_MODELS.EFFICIENT,
    requestType: 'npc_voices',
    inputTokens: result.usage.prompt_tokens || estimateTokenCount(SYSTEM + userPrompt),
    outputTokens: result.usage.completion_tokens || estimateTokenCount(result.content),
    responseTimeMs: Date.now() - startTime,
    success: true,
  }).catch(console.error)
  const voices = parseVoices(JSON.parse(result.content), people)
  for (const { id, voice } of voices) {
    // Never over one that was written while this was out.
    await prisma.nPC.updateMany({ where: { id, voice: null }, data: { voice } })
  }
  return { asked: people.length, answered: voices.length }
}
