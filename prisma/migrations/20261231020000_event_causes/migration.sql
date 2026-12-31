-- AlterTable
ALTER TABLE "world_events" ADD COLUMN "relatedIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "world_event_causes" (
    "eventId" TEXT NOT NULL,
    "causeId" TEXT NOT NULL,

    CONSTRAINT "world_event_causes_pkey" PRIMARY KEY ("eventId","causeId")
);

-- CreateIndex
CREATE INDEX "world_event_causes_causeId_idx" ON "world_event_causes"("causeId");

-- AddForeignKey
ALTER TABLE "world_event_causes" ADD CONSTRAINT "world_event_causes_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "world_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "world_event_causes" ADD CONSTRAINT "world_event_causes_causeId_fkey" FOREIGN KEY ("causeId") REFERENCES "world_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Wars already under way: say who and where they are against, so what follows
-- from them can still be traced back to how they started.
UPDATE "world_events" e
SET "relatedIds" = array_remove(ARRAY[w."defenderFactionId", w."contestedLocationId"], NULL)
FROM "War" w
WHERE e."type" = 'faction.warDeclared'
  AND w."campaignId" = e."campaignId"
  AND w."attackerFactionId" = e."targetId"
  AND w."startedTurn" = e."turnNumber";
