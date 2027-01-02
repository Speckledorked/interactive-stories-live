// src/lib/tutorial/content/orientation.ts
//
// The thing that appears the first time you open MythOS.
//
// Nothing in the product currently answers "what is this?" for someone who
// has just arrived. That is the single largest gap: a person who finds the
// platform is dropped straight into a campaign list with no idea what kind
// of thing they are looking at.
//
// ONE CARD. It used to be five, shown the moment somebody signed in, which put
// a lecture between a player and the invite they had just opened (#628). It is
// now shown when they first open a story, and says only what they need there.
// Everything else is met in play or looked up in /help.
//
// Money is in here because nobody should discover that turns cost money by
// being charged.

export interface OrientationCard {
  /** Stable id, used as a React key and in tests. */
  id: string
  title: string
  /** One or two short paragraphs. Plain prose. */
  body: string[]
  /** Optional mechanic id in the registry, for "read more". */
  learnMore?: string
}

export const ORIENTATION_CARDS: readonly OrientationCard[] = [
  {
    id: 'how-to-play',
    title: 'Before you begin',
    body: [
      'Say what your character does, in your own words. MythOS tells you what comes of it, and the world carries on while you are away.',
      'Each turn costs a little real money, taken from your balance. If there is not enough, you are told before you take it.',
      'If anything makes you uncomfortable, press X-Card at the top. You never have to say why.',
    ],
    learnMore: 'scene-cost',
  },
]
