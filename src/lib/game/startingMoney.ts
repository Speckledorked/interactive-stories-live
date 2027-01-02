// What an origin card starts with in its pocket (#629).
//
// The model that writes a card says how well off they are in a word, and the
// amount is decided here, so a noble in one world is not a hundred times
// richer than a noble in the next. Kept with the card's gear.

const AMOUNT = { none: 5, little: 30, enough: 100, plenty: 400 } as const
export type Purse = keyof typeof AMOUNT

export const PURSE_RULE = `- starting_gear.money: how well off they are in the money of this world, one of "none", "little", "enough", "plenty". Go by who they are: a runaway or a stranger from another world has none, a labourer little, somebody with a steady trade enough, the rich plenty. They should not all be the same`

export const readPurse = (raw: unknown): Purse | undefined => {
  const word = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return Object.hasOwn(AMOUNT, word) ? (word as Purse) : undefined
}

// For cards written before they said. Plain words for a person's means,
// which hold in any setting; anything else has a little.
const POOR = /\b(runaway|fugitive|beggar|orphan|urchin|homeless|penniless|destitute|refugee|castaway|escaped|exiled?|outcast|prisoner|slave|stranded|lost everything)\b/i
const RICH = /\b(noble(man|woman)?|heir(ess)?|wealthy|rich|aristocrats?|highborn|royal|prince(ss)?|tycoon|magnate|merchant)\b/i

export function startingMoney(card: {
  name: string
  description: string
  originFamiliarity: string
  startingGear: { money?: unknown } | null
}): number {
  const said = readPurse(card.startingGear?.money)
  if (said) return AMOUNT[said]
  // What was money at home is not money here.
  if (card.originFamiliarity === 'OUTSIDER') return AMOUNT.none
  const text = `${card.name} ${card.description}`
  // First, because an exiled prince is an exile.
  if (POOR.test(text)) return AMOUNT.none
  return RICH.test(text) ? AMOUNT.plenty : AMOUNT.little
}
