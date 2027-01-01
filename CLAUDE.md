# Working on MythOS

MythOS is a storytelling game: players act, a narrator model tells what
happens, and a simulated world carries on around them. Next.js 14, TypeScript,
Prisma on Postgres, deployed by Vercel.

`docs/ARCHITECTURE.md` says how it fits together, `CONTRIBUTING.md` how to cite
issues, and `docs/MIGRATIONS.md` how the database changes.

## Merging is releasing

Every merge to `main` goes live to real players within minutes, and runs its
migrations on the production database. There is no staging.

- Never push to `main`. Work on a branch and open a pull request.
- Merge only when every check is green, and only if the repository's owner has
  told you to. Otherwise leave it for them.
- Never skip, disable or weaken a test to get green.
- Never edit a migration that has been merged. Add another.
- Don't connect to the production database, and don't commit keys or `.env`
  files. This repository is public.

## Picking up an issue

- Read the whole issue and look at the code as it is now. Some are old.
- One issue to a pull request. Put `Closes #N` on a line of its own at the top of
  the description, one line for each issue it finishes.
- Fill in "What changed" and "Verification" from the template. Say plainly what
  you did not test.
- No partial fixes passed off as whole ones. If part is left, say which.

## Every change players would notice goes on the updates page

Add an entry at the very top of `src/lib/releases/releaseNotes.ts` in the same
pull request. Write it for players: what is different for them, not how it was
done. `gist` is one line of at most 180 characters. Work nobody would notice at
the table gets no entry.

## What players read

- The game master is MythOS. Never "AI", "the model" or "the prompt".
- No raw numbers, thresholds or odds behind the scenes, and no spoilers: nothing
  hidden in a world may show through the interface.
- Screens are mostly narrative. Before adding a button, see whether the story or
  something already on the screen can do it.
- Use they/them for anybody whose pronouns are not given.

## Every world is its own

People play in worlds of every kind, many taken from books and shows.

- Never use one setting's words (its ranks, its magic, its places) in prompts,
  templates, labels or release notes. Every campaign would pick them up.
- A feature must make sense in a world without magic, ranks or gold.
- What a character knows is theirs. Don't show a player what their character has
  not learned.

## The narrator

- Keep the system prompt the same from one turn to the next within a campaign,
  or caching stops working and every turn costs more. What changes each turn
  goes in the user prompt.
- A new model call costs the owner money each time it runs. Say in the pull
  request how often it will run, use the cheap model if it will do, and record
  it with `recordAICost`.
- Don't run anything that calls a paid model without the owner's yes.
- If the engine tracks something, the narrator has to be shown it, and the
  player has to be able to see it. Something saved and never read is a bug.

## Before you open a pull request

```
npx tsc --noEmit
npm run lint
npm run check:wiring
env -u DATABASE_URL -u RUN_DB_TESTS npx vitest run
```

`check:wiring` fails when a database column is written and never read, or the
reverse. If it names `src/lib/game/generatedColumnFlow.ts`, add your file there
with its role.

Tests named `*.liveDb.test.ts` need a throwaway Postgres 16 with pgvector: set
`DATABASE_URL` and `DATABASE_URL_UNPOOLED` to it, run `npx prisma migrate deploy`,
then `RUN_DB_TESTS=1 npx vitest run liveDb`. Never point them at a real database.

A number in `docs/ARCHITECTURE.md` with a `derived:` marker is checked by a test.
Adding an API route means updating the counts there.
