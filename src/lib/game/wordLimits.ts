// What a player may write of their own character. Shared by the sheet and the
// server (ownWords.ts).

/** The fields, and how long each may be: every one is read again on every turn. */
export const WORD_LIMITS = {
  name: 100, pronouns: 40, description: 1000, appearance: 1000, personality: 1000, backstory: 3000, goals: 1000,
} as const
export type WordField = keyof typeof WORD_LIMITS
export const isWordField = (key: string): key is WordField => key in WORD_LIMITS
