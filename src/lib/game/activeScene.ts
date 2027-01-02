// The scene being played, as the scene route reads it and the story page gets it.
// One description for both ends, so a field renamed in the database fails to
// compile on the screen that shows it.

import type { Character, Prisma } from '@prisma/client'

export const activeSceneInclude = {
  playerActions: {
    where: { status: 'pending' },
    include: {
      character: true,
      user: { select: { id: true, email: true, name: true } },
    },
  },
  // Ask-the-GM: out-of-character Q&A, visible to the whole party — never a
  // PlayerAction, never mechanically consequential (see GmClarification's
  // schema doc).
  gmClarifications: {
    include: { character: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.SceneInclude

export type ActiveScene = Prisma.SceneGetPayload<{ include: typeof activeSceneInclude }> & {
  sceneImage?: { sceneId: string; status: string; imageUrl: string | null } | null
}

/** What is left of a value once it has been sent: dates arrive as text. */
type Sent<T> = T extends Date ? string
  : T extends Prisma.JsonValue ? T
  : T extends (infer U)[] ? Sent<U>[]
  : T extends object ? { [K in keyof T]: Sent<T[K]> }
  : T

export type StoryScene = Sent<ActiveScene>
export type StoryCharacter = Sent<Character> & { away?: boolean }
