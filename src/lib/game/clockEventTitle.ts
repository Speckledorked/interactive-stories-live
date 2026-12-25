// src/lib/game/clockEventTitle.ts
//
// One place to title the timeline event a finished clock produces.
//
// These titles are read by players: the Rumors feed (EntityBrowser) renders
// a PUBLIC TimelineEvent's `title` verbatim, above its `summaryPublic`. So
// the feed used to carry entries like "Sanctified Chainbreak - Complete!"
// and "The Silver Ward Sanctification Push - Complete!", sitting directly
// beneath copy that promises "word of things happening elsewhere in the
// world — not witnessed firsthand, just heard about".
//
// Nobody overhears an exclamation mark. "- Complete!" is a job status, and
// reading it next to "The Chapel's Quiet Harvest" is the prose equivalent
// of showing a player a raw stat — the thing noRawSimulationNumbers already
// guards against on the numeric side.
//
// Why the success case gets no suffix at all: clock names are authored
// prose and arrive in every grammatical shape there is — noun phrases
// ("Sanctified Chainbreak"), verb phrases ("Jason Asano and Boris Ket Lundi
// Join Forces"), and whole clauses that already carry their own tense ("The
// Silver Ward Sanctification Push Begins"). There is no suffix that reads
// correctly after all three, so the name stands alone and the body says
// what happened.
//
// Failure does need marking. A named scheme appearing in the feed reads as
// having come off, so a collapse that went untitled would be actively
// misleading. "Undone" is the one word that follows any of those shapes
// without breaking.

export type ClockOutcome = 'succeeded' | 'failed'

export function clockEventTitle(clockName: string, outcome: ClockOutcome): string {
  const name = clockName.trim()
  return outcome === 'failed' ? `${name} — Undone` : name
}
