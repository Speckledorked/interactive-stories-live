// What one player is called in front of another.
//
// Never their email: it is how they sign in, and nobody at the table gave it
// to the others. A player who has not picked a display name is told apart by
// their character where there is one.

export const UNNAMED_PLAYER = 'A player'

export function playerName(
  user: { name?: string | null } | null | undefined,
  characterName?: string | null,
): string {
  const name = user?.name?.trim()
  if (name) return name
  return characterName ? `${UNNAMED_PLAYER} (${characterName})` : UNNAMED_PLAYER
}
