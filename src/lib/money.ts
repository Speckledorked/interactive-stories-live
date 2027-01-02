import { Circle, Coins, CreditCard, DollarSign, JapaneseYen, type LucideIcon } from 'lucide-react'

/** What a character sheet calls money in this world. Plain "money" when the world does not say. */
export function moneyName(universe?: string | null): { label: string; icon: LucideIcon } {
  const world = (universe ?? '').toLowerCase()
  const has = (...words: string[]) => words.some((w) => world.includes(w))
  if (has('hero', 'mha', 'modern')) return has('japan') ? { label: 'Yen', icon: JapaneseYen } : { label: 'Dollars', icon: DollarSign }
  if (has('space', 'sci-fi', 'cyberpunk')) return { label: 'Credits', icon: CreditCard }
  if (has('apocalypse', 'wasteland')) return { label: 'Caps', icon: Circle }
  if (has('fantasy')) return { label: 'Gold', icon: Coins }
  return { label: 'Money', icon: Coins }
}
