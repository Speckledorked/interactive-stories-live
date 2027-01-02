// Who may read a campaign message.
//
// Public / IC / OOC / SYSTEM rows have no target. A whisper is only for
// its author and its recipient — the same rule GET /messages already
// applies. Export used to load every message in the campaign, which
// handed every member every whisper.

export function messagesVisibleTo(userId: string): {
  OR: Array<{ targetUserId: null } | { targetUserId: string } | { authorId: string }>
} {
  return {
    OR: [
      { targetUserId: null },
      { targetUserId: userId },
      { authorId: userId },
    ],
  }
}
