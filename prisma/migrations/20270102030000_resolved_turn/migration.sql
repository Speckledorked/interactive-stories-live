-- One row for every turn that has been saved, so that it is saved once.
CREATE TABLE "ResolvedTurn" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "exchangeNumber" INTEGER NOT NULL,
    "story" JSONB,
    "begun" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "workedOnAt" TIMESTAMP(3),
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ResolvedTurn_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ResolvedTurn_sceneId_exchangeNumber_key" ON "ResolvedTurn"("sceneId", "exchangeNumber");

ALTER TABLE "ResolvedTurn" ADD CONSTRAINT "ResolvedTurn_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The whole of a roll, so that a turn told again keeps its dice.
ALTER TABLE "DiceRoll" ADD COLUMN "receipt" JSONB;
