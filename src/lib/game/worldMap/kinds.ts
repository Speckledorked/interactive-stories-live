// What sort of place something is, for its mark on the map and for finding
// it. Pure. locationType is whatever the world called it, so this reads it,
// and the name when that says nothing.

export const PLACE_KINDS = [
  { key: 'city', label: 'Cities and towns', words: /\b(city|town|village|capital|settlement|metropolis|hamlet|colony|district|quarter|neighbou?rhood|market|port|harbou?r|docks?)\b/ },
  { key: 'stronghold', label: 'Strongholds', words: /\b(castle|fort|fortress|keep|stronghold|citadel|tower|palace|manor|garrison|outpost|base|headquarters|barracks|prison|hold|gate|wall)\b/ },
  { key: 'ruin', label: 'Ruins and dungeons', words: /\b(ruins?|dungeon|crypt|tomb|catacombs?|cave|cavern|mine|lair|vault|labyrinth|graveyard|barrow|sewers?|wreck)\b/ },
  { key: 'holy', label: 'Temples and schools', words: /\b(temple|shrine|church|cathedral|monastery|abbey|sanctum|sanctuary|academy|school|university|library|college)\b/ },
  { key: 'wild', label: 'Wilds', words: /\b(wilderness|forest|woods?|mountains?|peaks?|hills?|swamp|marsh|desert|river|lake|valley|plains?|island|isle|coast|sea|bay|moor|jungle|tundra|pass|canyon|glacier|nature)\b/ },
  { key: 'other', label: 'Other places', words: /(?:)/ },
] as const
export type PlaceKind = (typeof PLACE_KINDS)[number]['key']

export function placeKind(type: string | null, name: string): PlaceKind {
  const read = (s: string) => PLACE_KINDS.find((k) => k.key !== 'other' && k.words.test(s.toLowerCase().replace(/_/g, ' ')))?.key
  return (type ? read(type) : undefined) ?? read(name) ?? 'other'
}
