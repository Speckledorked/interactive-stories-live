-- Scenes the players were in are no longer rolled up into summaries of an era.
-- Bring back the ones that were. Their embeddings were cleared at the time and
-- are made again on the next world turn.
UPDATE "campaign_memories"
   SET "archivedAt" = NULL, "consolidatedIntoId" = NULL
 WHERE "memoryType" = 'SCENE' AND "archivedAt" IS NOT NULL;
