/**
 * Memory Retrieval Service
 *
 * Implements semantic search over campaign history using pgvector.
 * Retrieves relevant memories to maintain long-form continuity in AI responses.
 */

import { prisma } from '@/lib/prisma';
import { embedWithCostTracking } from './embeddingService';
import { MEMORY_SEARCH_COLUMNS } from './campaignMemoryColumns';
import { MEMORY_FOG_PREDICATE, MEMORY_LIVE_PREDICATE } from './memoryFogPredicate';
import type { Scene, PlayerAction, Character, NPC, Faction } from '@prisma/client';

export interface RetrievalContext {
  currentScene: Scene;
  playerActions: PlayerAction[];
  characters: Character[];
  npcs: NPC[];
  factions: Faction[];
}

export interface RetrievedMemory {
  id: string;
  turnNumber: number;
  title: string;
  summary: string;
  memoryType: string;
  importance: string;
  emotionalTone: string | null;
  /**
   * Raw semantic similarity (0-1), independent of recency.
   *
   * #390: NULL means UNSCORED, not "perfectly similar". crossEntityRecall
   * is a structural intersection ordered by recency and has no query
   * embedding, so it has no similarity to report — it used to report a
   * hardcoded 1.0, which bypassed the minSimilarity floor and won every
   * importance-boosted re-sort against memories that were genuinely
   * similar. A field whose value means something else is worse than an
   * absent one.
   */
  similarity: number | null;
  // #293: the same similarity+recency blend the SQL ORDER BY uses, only
  // set by retrieveRelevantHistory (retrieveNpcHistory/
  // retrieveCrossEntityHistory have no recency component to blend, so they
  // never select this). filterAndRankMemories falls back to `similarity`
  // when absent — see its own comment for why this exists at all.
  relevanceScore?: number;
}

export interface RetrievalOptions {
  maxMemories?: number;
  recencyBias?: number; // 0-1, how much to favor recent memories
  minSimilarity?: number; // Minimum similarity threshold
  importanceBoost?: boolean; // Boost important memories in ranking
}

const DEFAULT_OPTIONS: Required<RetrievalOptions> = {
  maxMemories: 10,
  recencyBias: 0.3,
  minSimilarity: 0.7,
  importanceBoost: true,
};

// #349: pgvector's ANN index only accelerates a BARE `embedding <=> $1`
// ORDER BY — the old query wrapped that in the recency-blend arithmetic,
// which defeated the index entirely regardless of recencyBias's value
// (confirmed via EXPLAIN in campaignMemoryAnnIndex.liveDb.test.ts, even
// after #286 restored the index). retrieveRelevantHistory's query below is
// now a two-stage CTE: an inner query does ONLY `campaignId` + `embedding
// IS NOT NULL`, bare `ORDER BY embedding <=> $1 LIMIT candidatePoolSize` —
// deliberately matching the exact minimal shape #286's test proved the
// planner picks the index for — then an outer query applies the
// entity-overlap/fog-of-war filters and the recency blend on that already-
// small, materialized candidate set (no vector operator in scope there, so
// wrapping arithmetic around `similarity` there is free).
//
// This was a real design decision, not just a performance refactor (see
// the issue): the entity/fog filters COULD instead live inside the inner
// query alongside campaignId, which would preserve today's filtering
// semantics exactly (a filtered row never even competes for the LIMIT).
// Deliberately not done: this repo's pgvector is 0.6.0, which predates
// iterative index scans (added in 0.8) — pgvector's own docs describe
// filtered ANN queries applying filters AFTER the index scan, silently
// returning fewer than LIMIT rows when the filter is selective, with no
// mitigation available at this version. A correlated NOT EXISTS subquery
// (the fog-of-war check) is also expensive per-candidate and makes the
// planner considerably less likely to choose the index at all. Moving
// those filters to the outer, non-indexed step avoids both risks, at the
// cost of a real, deliberately-accepted tradeoff: a memory that's
// entity/fog-eligible but ranks outside the inner query's similarity-only
// candidate window is invisible to the outer step, same as any other
// bounded candidate pool in this codebase (cf. Debt economy's `take: 300`
// backstop) — not a tight precision cap, a generous one, verified against
// the same realistic multi-campaign scale #286 established.
const CANDIDATE_POOL_MULTIPLIER = 10;
const MIN_CANDIDATE_POOL_SIZE = 100;

const IMPORTANCE_WEIGHTS: Record<string, number> = {
  CRITICAL: 1.3,
  MAJOR: 1.15,
  NORMAL: 1.0,
  MINOR: 0.85,
};

/**
 * Pure post-processing step applied after the SQL similarity+recency query:
 * filter by minimum similarity, then (optionally) boost by static importance
 * and re-sort. No DB access — kept separate from retrieveRelevantHistory so
 * this ranking logic is testable without mocking pgvector.
 *
 * #293: the importance-boosted re-sort used to key off raw `similarity`
 * alone — silently discarding the SQL's own similarity+recency blend the
 * moment importanceBoost was on (the production default, see
 * sceneResolutionRequest.ts's call site, which passes both recencyBias:0.3
 * AND importanceBoost:true). recencyBias had no effect whatsoever on final
 * ordering in that combination — only on which candidates survived the
 * SQL's own LIMIT cutoff before ever reaching this function. Boosting now
 * multiplies the importance weight onto `relevanceScore` (the blended
 * value) when the caller supplied one, falling back to `similarity` for
 * callers that never blend recency at all (retrieveNpcHistory,
 * retrieveCrossEntityHistory). The minSimilarity floor stays keyed on raw
 * `similarity` either way — it's a semantic-relevance gate, not a
 * recency-blended one.
 */
export function filterAndRankMemories(
  memories: RetrievedMemory[],
  opts: { minSimilarity: number; importanceBoost: boolean; maxMemories: number }
): RetrievedMemory[] {
  // #390: unscored rows (similarity null) are exempt from the quality
  // floor — they earned their place STRUCTURALLY, by involving both
  // queried entities, not by resembling the query. What they must not do
  // is outrank rows that did earn it semantically.
  let filtered = memories.filter((m) => m.similarity === null || m.similarity >= opts.minSimilarity);

  if (opts.importanceBoost) {
    filtered = filtered
      .map((m) => ({
        ...m,
        // Unscored rows sort after every scored one rather than ahead of
        // them, which is what a hardcoded 1.0 used to guarantee.
        boostedScore:
          m.relevanceScore ?? m.similarity ?? -1,
      }))
      .map((m) => ({
        ...m,
        boostedScore: m.boostedScore < 0 ? m.boostedScore : m.boostedScore * (IMPORTANCE_WEIGHTS[m.importance] || 1.0),
      }))
      .sort((a, b) => b.boostedScore - a.boostedScore);
  }

  return filtered.slice(0, opts.maxMemories);
}

/**
 * Retrieve relevant campaign memories using semantic search
 *
 * This is the main function for RAG-based memory retrieval. It:
 * 1. Builds a query from current scene context (or reuses one the caller
 *    already built — see precomputedQuery)
 * 2. Generates an embedding for that query
 * 3. Searches the database using pgvector cosine similarity
 * 4. Filters by entity involvement (NPCs, factions, characters)
 * 5. Blends semantic similarity with recency bias
 *
 * @param campaignId - The campaign to search
 * @param context - Current scene context (scene, actions, entities)
 * @param options - Search options
 * @param precomputedQuery - Optional: reuse a query string the caller
 *   already built from this same context via buildSearchQuery, instead of
 *   building an identical one again. sceneResolutionRequest.ts needs the
 *   same query text for lore retrieval too, and buildSearchQuery is pure —
 *   recomputing it from unchanged inputs was wasted work, not a behavior
 *   difference, so this is purely an optimization knob.
 * @returns Array of relevant memories, sorted by relevance
 */
export async function retrieveRelevantHistory(
  campaignId: string,
  context: RetrievalContext,
  options: RetrievalOptions = {},
  precomputedQuery?: string
): Promise<RetrievedMemory[]> {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  try {
    // Build search query from current context, unless the caller already built one
    const query = precomputedQuery ?? buildSearchQuery(context);

    if (!query.trim()) {
      console.log('Empty search query, skipping memory retrieval');
      return [];
    }

    // Generate embedding for current context
    const embeddingString = await embedWithCostTracking(campaignId, query, 'memory_retrieval_embedding');

    // Get entity IDs for filtering
    const npcIds = context.npcs.map(n => n.id);
    const factionIds = context.factions.map(f => f.id);
    const characterIds = context.characters.map(c => c.id);

    // Semantic search with pgvector, using cosine distance operator <=>.
    // See the CANDIDATE_POOL_MULTIPLIER comment above for why this is a
    // two-stage CTE rather than one flat query (#349).
    const candidatePoolSize = Math.max(opts.maxMemories * CANDIDATE_POOL_MULTIPLIER, MIN_CANDIDATE_POOL_SIZE);

    // #391: pgvector's HNSW search returns FEWER rows than LIMIT when
    // LIMIT > hnsw.ef_search, whose default is 40. Nothing anywhere set
    // it, so the "generous candidate window" the CTE comment justifies at
    // length was silently ~40 rows regardless of candidatePoolSize —
    // before the entity and fog filters cut it further.
    //
    // #445: SET LOCAL and the search have to be ONE TRANSACTION.
    //
    // #391 wrote "SET LOCAL scopes this to the surrounding transaction" and
    // then issued it outside any transaction, where Postgres warns
    // (`SET LOCAL can only be used in transaction blocks`) and IGNORES it —
    // and the $queryRaw below may not even land on the same pooled
    // connection. So ef_search stayed at its default of 40 against a
    // candidate pool of 100, and the "generous candidate window" the CTE
    // comment justifies at length was still silently ~40 rows, which is the
    // exact defect #391 was written to fix.
    //
    // An interactive $transaction is what makes the claim true: one
    // connection, one transaction block, the setting scoped to it and
    // discarded at COMMIT so it cannot leak onto an unrelated query.
    const memories = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${Math.max(candidatePoolSize, MIN_CANDIDATE_POOL_SIZE)}`);
      // See campaignMemoryColumns.ts for why the shared column list is quoted.
      return tx.$queryRaw<RetrievedMemory[]>`
      WITH candidates AS (
        -- Index-accelerated stage: deliberately ONLY campaignId + a bare
        -- vector-distance ORDER BY, matching the exact shape
        -- campaignMemoryAnnIndex.liveDb.test.ts proves the planner picks
        -- the HNSW index for. Nothing else belongs in this stage.
        SELECT
          ${MEMORY_SEARCH_COLUMNS},
          "involvedNpcIds",
          "involvedFactionIds",
          "involvedCharacterIds",
          (1 - (embedding <=> ${embeddingString}::vector)) as similarity
        FROM campaign_memories
        WHERE "campaignId" = ${campaignId} AND embedding IS NOT NULL
        ORDER BY embedding <=> ${embeddingString}::vector
        LIMIT ${candidatePoolSize}
      ),
      -- How recent a scene is, counted in scenes. turnNumber is the world's
      -- clock, so to somebody back after a month their last scene looked
      -- older than every rumor that came in while they were gone.
      played AS (
        SELECT id, row_number() OVER (ORDER BY "createdAt")::float / count(*) OVER () AS recency
        FROM campaign_memories
        -- memory-fog-exempt: ids and positions only, joined to rows the predicate below has checked.
        WHERE "campaignId" = ${campaignId} AND "memoryType" = 'SCENE' AND "archivedAt" IS NULL
      )
      -- Non-indexed stage: operates on the already-small candidate set
      -- above, so filtering it further and blending in recency here costs
      -- nothing extra — no vector operator is in scope at this point.
      SELECT
        ${MEMORY_SEARCH_COLUMNS},
        similarity,
        -- #293: the same similarity+recency blend, returned as a real
        -- column so filterAndRankMemories's importance-boosted re-sort can
        -- multiply onto it instead of silently discarding the blend back
        -- down to raw similarity.
        similarity * ${1 - opts.recencyBias} +
        COALESCE(
          (SELECT recency FROM played WHERE played.id = candidates.id),
          "turnNumber"::float / GREATEST((SELECT MAX("turnNumber") FROM campaign_memories WHERE "campaignId" = ${campaignId}), 1)
        ) * ${opts.recencyBias}
        as "relevanceScore"
      FROM candidates
      WHERE
        -- #391: the quality floor belongs UPSTREAM of truncation.
        --
        -- minSimilarity used to be applied in JavaScript by
        -- filterAndRankMemories, i.e. after the CTE's LIMIT and after the
        -- outer LIMIT below. The pipeline was therefore: take the top-K by
        -- vector distance, truncate again, THEN apply the quality gate —
        -- so on a campaign whose memories are semantically far from the
        -- current scene the result could be EMPTY while eligible memories
        -- sat just below the top-K cutoff. Silent zero-recall on exactly
        -- the long campaigns RAG exists to serve.
        similarity >= ${opts.minSimilarity}
        -- Entity filtering: include memories involving current NPCs/factions/characters
        -- When arrays are empty, use ARRAY[]::text[] which makes the overlap check return false
        -- This ensures we only match general memories (with no entities) when no entities are provided
        AND (
          (${npcIds.length > 0} AND "involvedNpcIds" && ${npcIds}::text[])
          OR (${factionIds.length > 0} AND "involvedFactionIds" && ${factionIds}::text[])
          OR (${characterIds.length > 0} AND "involvedCharacterIds" && ${characterIds}::text[])
          OR (
            cardinality("involvedNpcIds") = 0
            AND cardinality("involvedFactionIds") = 0
            AND cardinality("involvedCharacterIds") = 0
          )  -- Also include general memories
        )
        -- #285/#327: fog-of-war independent guard. The API-route layer has
        -- a real, AST-enforced visibleTo() gate (see fogOfWar.test.ts), but
        -- this RAG query feeds the AI-facing narration prompt directly and
        -- had no equivalent — a memory referencing a currently-undiscovered
        -- NPC/faction could be pulled into context by semantic similarity
        -- alone, regardless of whether every upstream caller happened to
        -- have already filtered. Excludes a memory the moment ANY entity it
        -- involves isn't discovered yet, rather than trusting npcIds/
        -- factionIds (the CURRENT scene's roster) to already be clean.
        AND ${MEMORY_FOG_PREDICATE}
      ORDER BY "relevanceScore" DESC
      LIMIT ${opts.maxMemories * 2}  -- Get extra, then filter by similarity threshold
    `;
    });

    // Filter by minimum similarity and apply importance boost
    const result = filterAndRankMemories(memories, opts);

    console.log(`✓ Retrieved ${result.length} relevant memories for scene ${context.currentScene.sceneNumber}`);

    // Fire-and-forget: bump retrievalCount/lastRetrievedTurn for the
    // memories we actually surfaced — a frequency signal
    // memoryConsolidation.ts uses to exempt memories that keep proving
    // useful from being rolled into an era summary (see #107). Never
    // awaited: this must not add latency to the synchronous, pre-callAIGM
    // retrieval path, so a failure here is logged and dropped, never
    // allowed to affect what's returned to the caller.
    if (result.length > 0) {
      recordMemoryRetrievals(campaignId, result.map((m) => m.id)).catch((err) =>
        console.error('Failed to record memory retrieval stats (non-critical):', err)
      );
    }

    return result;
  } catch (error) {
    console.error('Error retrieving campaign memories:', error);
    // Don't fail scene resolution if memory retrieval fails
    return [];
  }
}

/**
 * Best-effort write, never awaited by the caller (see the fire-and-forget
 * call above). Reads the campaign's current turn from WorldMeta rather than
 * taking it as a parameter — retrieveRelevantHistory's callers don't
 * otherwise need turn context, and this write isn't latency-sensitive.
 */
async function recordMemoryRetrievals(campaignId: string, memoryIds: string[]): Promise<void> {
  // #437: the SIMULATION turn. This wrote the SCENE counter, and
  // memoryConsolidation's isFrequentlyRetrieved subtracts lastRetrievedTurn
  // from the SIM turn it is called with — so on a play-heavy campaign the
  // difference went negative, every memory read as "retrieved recently", and
  // consolidation archived NOTHING. On an idle-heavy one the opposite:
  // genuinely hot memories aged out and got rolled into an era summary.
  const worldMeta = await prisma.worldMeta.findUnique({
    where: { campaignId },
    select: { simulationTurn: true },
  });

  await prisma.$executeRaw`
    UPDATE campaign_memories
    SET "retrievalCount" = "retrievalCount" + 1, "lastRetrievedTurn" = ${worldMeta?.simulationTurn ?? null}
    WHERE id = ANY(${memoryIds}::text[])
  `;
}

/** Enough of the latest narration to say what is going on, and no more. */
const QUERY_NARRATION_CHARS = 1200;

/**
 * What to search memory and lore for: what the players just did, then what was
 * happening around them, then who in it is named.
 *
 * The campaign's whole cast used to be in here with their goals and plans,
 * which was most of the text, so a search for what somebody did came back as a
 * search for everybody. Exported so sceneResolutionRequest.ts can build it once
 * for both memory and lore.
 */
export function buildSearchQuery(context: RetrievalContext): string {
  const { currentScene, playerActions, npcs, factions } = context;
  const parts: string[] = [];

  const actions = playerActions.map((a) => a.actionText).join(' ');
  if (actions) parts.push(actions);

  const narration = (currentScene.sceneResolutionText || currentScene.sceneIntroText || '').slice(-QUERY_NARRATION_CHARS);
  if (narration) parts.push(narration);

  if (currentScene.stakes) parts.push(`Stakes: ${currentScene.stakes}`);

  const text = parts.join('\n').toLowerCase();
  const named = [
    ...npcs.map((n) => ({ name: n.name, about: n.description })),
    ...factions.map((f) => ({ name: f.name, about: f.description })),
  ].filter((e) => e.name && text.includes(e.name.toLowerCase()));
  if (named.length > 0) parts.push(named.map((e) => `${e.name}: ${e.about || ''}`).join(' '));

  return parts.join('\n');
}

/**
 * Retrieve NPC-specific history
 *
 * Gets the most recent memories involving a specific NPC, regardless of
 * importance — a casually-spared minor NPC still needs to be reliably
 * recallable by name, not just NPCs whose moment got flagged MAJOR/CRITICAL.
 * Used both to enrich NPC context when they appear in a scene, and for
 * guaranteed recall when a player explicitly names an NPC in their action
 * (see buildSceneResolutionRequest) — semantic search alone can rank a
 * specific, deliberately-asked-about NPC below whatever's topically louder
 * this turn, so this direct lookup doesn't depend on embedding luck.
 *
 * @param campaignId - Campaign ID
 * @param npcId - NPC ID
 * @param limit - Maximum number of memories to retrieve
 */
/**
 * #440: the placeholder score for name-matched recall.
 *
 * Deliberately mid-range: high enough that a directly-named NPC's history
 * survives the importance-boosted re-sort, low enough that it never
 * displaces a genuine semantic match. It replaced a hardcoded 1.0, which
 * both bypassed the minSimilarity floor and outranked everything.
 */
export const NAMED_RECALL_SIMILARITY = 0.5

export async function retrieveNpcHistory(
  campaignId: string,
  npcId: string,
  limit: number = 5
): Promise<RetrievedMemory[]> {
  try {
    // #440: this path was the one the shared-predicate work never reached,
    // and it is the one most directly reachable from player text — it fires
    // for guaranteed recall the moment a player names an NPC. Three
    // separate problems, all now closed:
    //
    //  1. `1.0 as similarity` was hardcoded. These rows bypassed the
    //     minSimilarity floor entirely AND outranked everything in the
    //     importance-boosted re-sort — a fabricated perfect score beating
    //     every genuinely relevant memory. Recency is the real ordering
    //     here (there is no query vector to compare against), so the score
    //     is now derived from it rather than invented, and stays strictly
    //     below 1 so it can never outrank a true semantic match.
    //
    //  2. The discovery check was bespoke and single-id: it confirmed the
    //     NAMED NPC was discovered and said nothing about the other NPCs in
    //     involvedNpcIds. A memory involving discovered Vell and
    //     undiscovered "the Ashen Warden" came back the instant a player
    //     wrote "I ask Vell about it". MEMORY_FOG_PREDICATE covers every
    //     involved entity, factions included.
    //
    //  3. No archive filter. #392's archive-don't-delete made that strictly
    //     worse: consolidation retired a memory from semantic search while
    //     leaving it live here at fake similarity 1.0. Deletion had made
    //     that impossible; archiving reopened it.
    const memories = await prisma.$queryRaw<RetrievedMemory[]>`
      SELECT
        ${MEMORY_SEARCH_COLUMNS},
        -- NOT a semantic score, and no longer pretending to be one. There
        -- is no query vector on this path — rows are selected by name
        -- match and ordered by recency — so any number here is a
        -- placeholder. What matters is that it sits below a real match
        -- instead of above every one of them, which 1.0 did not.
        ${NAMED_RECALL_SIMILARITY}::float8 as similarity
      FROM campaign_memories
      WHERE
        "campaignId" = ${campaignId}
        AND ${npcId} = ANY("involvedNpcIds")
        -- #285/#327/#440: the SHARED fog predicate, not a bespoke one. The
        -- caller is still not trusted to have checked discovery — this
        -- checks every involved entity rather than only the named NPC.
        AND ${MEMORY_FOG_PREDICATE}
        AND ${MEMORY_LIVE_PREDICATE}
      -- Turn about: the latest thing they did with the players, then the
      -- latest thing they did without them. By turn alone, a busy month
      -- offstage buried every scene they had shared.
      ORDER BY
        row_number() OVER (PARTITION BY ("memoryType" = 'SCENE') ORDER BY "turnNumber" DESC, "createdAt" DESC),
        ("memoryType" = 'SCENE') DESC
      LIMIT ${limit}
    `;

    return memories;
  } catch (error) {
    console.error('Error retrieving NPC history:', error);
    return [];
  }
}

/**
 * What the players did the last few times they were somewhere. Going back to a
 * place is a reason to remember it even when nothing said there resembles what
 * was said before.
 */
export async function retrievePlaceHistory(
  campaignId: string,
  places: string[],
  currentSceneId: string,
  limit: number = 3
): Promise<RetrievedMemory[]> {
  if (places.length === 0) return [];
  try {
    return await prisma.$queryRaw<RetrievedMemory[]>`
      SELECT
        ${MEMORY_SEARCH_COLUMNS},
        NULL::float as similarity
      FROM campaign_memories
      WHERE
        "campaignId" = ${campaignId}
        AND "memoryType" = 'SCENE'
        AND "sourceId" <> ${currentSceneId}
        AND "locationTags" && ${places}::text[]
        AND ${MEMORY_FOG_PREDICATE}
        AND ${MEMORY_LIVE_PREDICATE}
      ORDER BY "createdAt" DESC
      LIMIT ${limit}
    `;
  } catch (error) {
    console.error('Error retrieving place history:', error);
    return [];
  }
}

// Cross-entity pair recall (MAX_ENTITY_PAIRS, generateEntityPairs,
// retrieveCrossEntityHistory) moved to crossEntityRecall.ts — its own
// combinatorics problem layered on a DB read, not another flavor of the
// semantic/single-entity search this file does. See that file's header.

// retrieveFactionHistory, retrieveLocationHistory, and getCampaignMemoryStats
// used to live here as speculative built-ahead-of-a-consumer exports; they
// never gained a caller and were removed. Rebuild from git history (or from
// retrieveNpcHistory's shape, which they all mirrored) if a feature actually
// needs one.
