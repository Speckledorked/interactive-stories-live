// Who may read a campaign note.
//
// PRIVATE is the author's alone. SHARED and GM are visible to every
// campaign member: the single-note GET, the default list, and the live
// note broadcast all already treat GM notes as table-visible (in this
// AI-run table they are system notes, not a host-only channel). Fog of
// war (`visibleTo`) gates NPCs, factions, locations, and clocks — not
// notes — so GM visibility stays aligned with the single-note route
// rather than with those entity gates.

export const NOTE_VISIBILITIES = ['PRIVATE', 'SHARED', 'GM'] as const
export type NoteVisibility = (typeof NOTE_VISIBILITIES)[number]

export function isNoteVisibility(value: string): value is NoteVisibility {
  return (NOTE_VISIBILITIES as readonly string[]).includes(value)
}

/** Prisma `where` fragment: notes this member is allowed to read. */
export function notesVisibleTo(userId: string): {
  OR: Array<
    | { authorId: string; visibility: 'PRIVATE' }
    | { visibility: 'SHARED' }
    | { visibility: 'GM' }
  >
} {
  return {
    OR: [
      { authorId: userId, visibility: 'PRIVATE' },
      { visibility: 'SHARED' },
      { visibility: 'GM' },
    ],
  }
}

/**
 * Narrow a visibility filter without dropping the ownership rule.
 * PRIVATE stays scoped to the caller; SHARED and GM stay table-visible.
 */
export function notesVisibleToWithFilter(
  userId: string,
  visibility: NoteVisibility
): { visibility: 'PRIVATE'; authorId: string } | { visibility: 'SHARED' | 'GM' } {
  if (visibility === 'PRIVATE') {
    return { visibility: 'PRIVATE', authorId: userId }
  }
  return { visibility }
}
