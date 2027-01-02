// What a player should do next in a campaign, for the top of its page. Worked
// out from what that page already has, and said in a line or two.

import { inWords, stillToAct, type PartyMember } from './party'

interface StepScene {
  status: string
  isPaused?: boolean
  participants?: unknown
  currentExchange?: number | null
  playerActions?: { userId: string; exchangeNumber: number }[]
  sceneIntroText?: string | null
  sceneResolutionText?: string | null
}

export interface NextStep {
  /** Where the player stands, in a few words. */
  line: string
  /** What goes with it: how the story last left off, or what to do. */
  detail?: string
  /** True when `detail` is the story's own words. */
  quoted?: boolean
  action: string
  goes: 'create' | 'story'
}

const EXCERPT_CHARS = 200

/** The last sentence or two of the telling, whole ones where it can be. */
export function lastWords(text: string | null | undefined, max = EXCERPT_CHARS): string | undefined {
  // Three dashes on a line of their own stand between turns.
  const said = (text ?? '').replace(/^\s*-{3,}\s*$/gm, '').replace(/[*_#>]/g, '').replace(/\s+/g, ' ').trim()
  if (!said) return undefined
  if (said.length <= max) return said
  const tail = said.slice(-max)
  // Just after the first sentence that ends inside the tail.
  const from = tail.match(/[.!?]["'\u201d\u2019]?\s+/)
  const whole = from ? tail.slice(from.index! + from[0].length) : ''
  return whole.length >= 40 ? whole : `\u2026${tail.slice(tail.indexOf(' ') + 1)}`
}

export function nextStep({ userId, party, scenes }: {
  userId: string | undefined
  /** Characters in play: nobody whose player has left. */
  party: PartyMember[]
  /** Newest first. */
  scenes: StepScene[]
}): NextStep {
  const all = party.filter((c) => c.userId === userId)
  const mine = all.filter((c) => c.isAlive !== false)
  if (mine.length === 0) {
    return all.length > 0
      ? { line: `${inWords(all.map((c) => c.name))} ${all.length > 1 ? 'are' : 'is'} gone.`, detail: 'The world goes on. Somebody else could walk into it.', action: 'Make a new character', goes: 'create' }
      : { line: 'Nobody here knows you yet.', detail: 'Decide who you are, and step in.', action: 'Make your character', goes: 'create' }
  }

  const open = scenes.filter((s) => s.status === 'AWAITING_ACTIONS' || s.status === 'RESOLVING')
  const inIt = (s: StepScene) => {
    const { scoped, characterIds = [] } = (s.participants ?? {}) as { scoped?: boolean; characterIds?: string[] }
    return !scoped || mine.some((c) => characterIds.includes(c.id))
  }
  const here = open.filter(inIt)
  const waitingIn = here.map((scene) => ({ scene, left: stillToAct(scene, party, open) }))
  const toldBy = (s: StepScene) => lastWords(s.sceneResolutionText) ?? lastWords(s.sceneIntroText)
  const story = (s: StepScene) => ({ detail: toldBy(s), quoted: true, goes: 'story' as const })

  const paused = here.find((s) => s.isPaused)
  if (paused && here.length === 1) return { line: 'The scene is paused.', detail: 'It goes on when the party is ready.', action: 'Go to the scene', goes: 'story' }

  for (const { scene, left } of waitingIn) {
    const me = left.filter((c) => c.userId === userId)
    if (scene.status === 'AWAITING_ACTIONS' && !scene.isPaused && me.length > 0) {
      return { line: `Your move, ${inWords(me.map((c) => c.name))}.`, ...story(scene), action: 'Take your turn' }
    }
  }
  if (waitingIn.length > 0) {
    const { scene, left } = waitingIn[0]
    return scene.status === 'RESOLVING' || left.length === 0
      ? { line: 'What happens next is being told.', ...story(scene), action: 'Go to the scene' }
      : { line: `Waiting on ${inWords(left.map((c) => c.name))}.`, ...story(scene), action: 'Read the scene' }
  }

  const last = scenes.find(inIt)
  return last
    ? { line: 'The last scene has closed.', ...story(last), action: 'Begin the next one' }
    : { line: 'The story has not begun.', detail: `${inWords(mine.map((c) => c.name))} ${mine.length > 1 ? 'are' : 'is'} ready.`, action: 'Begin the first scene', goes: 'story' }
}
