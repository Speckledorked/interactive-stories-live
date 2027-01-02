// Who may read a campaign note.
//
// PRIVATE is the author's alone. SHARED is visible to every campaign
// member. GM notes are host-only: only a campaign admin may read them,
// including on the list, the single-note route, live broadcasts, and
// export. Fog of war (`visibleTo`) gates NPCs, factions, locations, and
// clocks — notes use this rule instead.

export const NOTE_VISIBILITIES = ['PRIVATE', 'SHARED', 'GM'] as const
export type NoteVisibility = (typeof NOTE_VISIBILITIES)[number]

export function isNoteVisibility(value: string): value is NoteVisibility {
  return (NOTE_VISIBILITIES as readonly string[]).includes(value)
}

type NoteVisibilityClause =
  | { authorId: string; visibility: 'PRIVATE' }
  | { visibility: 'SHARED' }
  | { visibility: 'GM' }

/** Prisma `where` fragment: notes this member is allowed to read. */
export function notesVisibleTo(userId: string, isAdmin: boolean): { OR: NoteVisibilityClause[] } {
  const clauses: NoteVisibilityClause[] = [
    { authorId: userId, visibility: 'PRIVATE' },
    { visibility: 'SHARED' },
  ]
  if (isAdmin) clauses.push({ visibility: 'GM' })
  return { OR: clauses }
}

/**
 * Narrow a visibility filter without dropping the ownership rule.
 * PRIVATE stays scoped to the caller. GM is host-only: a non-admin
 * filter matches nothing rather than listing the host's notes.
 */
export function notesVisibleToWithFilter(
  userId: string,
  visibility: NoteVisibility,
  isAdmin: boolean
): { visibility: 'PRIVATE'; authorId: string } | { visibility: 'SHARED' } | { visibility: 'GM' } | { id: string } {
  if (visibility === 'PRIVATE') {
    return { visibility: 'PRIVATE', authorId: userId }
  }
  if (visibility === 'GM' && !isAdmin) {
    // Impossible id: the query returns no rows, and a player asking for
    // GM notes learns nothing about whether any exist.
    return { id: '' }
  }
  return { visibility }
}
