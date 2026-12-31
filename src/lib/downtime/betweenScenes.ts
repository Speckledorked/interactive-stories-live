// What the storyteller is told of how the party spends its days when no scene
// is running.

import { prisma } from '@/lib/prisma'

/** Days something finished is still worth mentioning. */
const LATELY = 14 * 24

type Spent = { summary: string; status: string; currentDay: number; estimatedDays: number; outcomes: unknown; events: Array<{ dayNumber: number; eventText: string }> }

/** Pure. */
export function describeSpent(name: string, a: Spent): string {
  // Never the full account, which says what they found out. That is theirs.
  const came = (a.outcomes as { primaryOutcome?: string } | null)?.primaryOutcome
  if (a.status !== 'ACTIVE') return `${name} lately finished this: ${a.summary}${came ? ` What came of it: ${came}` : ''}`
  const left = a.estimatedDays - a.currentDay
  const last = a.events.filter((e) => e.dayNumber <= a.currentDay).at(-1)
  return `${name} is in the middle of this: ${a.summary} (${a.currentDay === 0 ? 'only just begun' : a.currentDay === 1 ? 'a day in' : `${a.currentDay} days in`}, about ${left <= 1 ? 'a day' : `${left} days`} to go).${last ? ` Last: ${last.eventText}` : ''}`
}

export async function betweenScenes(characters: Array<{ id: string; name: string }>, nowHours: number): Promise<string[]> {
  const spent = await prisma.downtimeActivity.findMany({
    where: {
      characterId: { in: characters.map((c) => c.id) },
      OR: [{ status: 'ACTIVE' }, { status: { in: ['COMPLETED', 'FAILED'] }, finishedAtHours: { gte: nowHours - LATELY } }],
    },
    select: {
      characterId: true, summary: true, status: true, currentDay: true, estimatedDays: true, outcomes: true,
      events: { orderBy: { dayNumber: 'asc' }, select: { dayNumber: true, eventText: true }, take: 60 },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 12,
  })
  return spent.map((a) => describeSpent(characters.find((c) => c.id === a.characterId)!.name, a))
}
