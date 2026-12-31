// src/lib/lore/limits.ts
// Import-free so the admin panel can use these without pulling in the server.

/** Pages one wiki import brings in. Importing the same wiki again adds the next batch. */
export const WIKI_MAX_PAGES = 3000

/**
 * Titles considered before choosing. Only the very largest wikis (Wikipedia)
 * exceed it; those need categories picked to import sensibly.
 */
export const WIKI_CANDIDATE_CEILING = 50_000

/**
 * A campaign created from a wiki stays locked until its world is seeded, so
 * seeding starts once this many pages are in rather than waiting for all of
 * them. They are the essentials (essentials.ts), which come first.
 */
export const WIKI_PAGES_BEFORE_RESEED = 240
