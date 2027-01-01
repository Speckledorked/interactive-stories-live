-- Somebody asking for help, and an ask that came to nothing.
ALTER TYPE "QuestStatus" ADD VALUE 'OFFERED';
ALTER TYPE "QuestStatus" ADD VALUE 'LAPSED';

ALTER TABLE "Quest" ADD COLUMN "needKind" TEXT;
ALTER TABLE "Quest" ADD COLUMN "needTargetId" TEXT;
ALTER TABLE "Quest" ADD COLUMN "offeredTurn" INTEGER;
ALTER TABLE "Quest" ADD COLUMN "rewardGold" INTEGER;
ALTER TABLE "Quest" ADD COLUMN "causeEventId" TEXT;

CREATE INDEX "Quest_causeEventId_idx" ON "Quest"("causeEventId");

ALTER TABLE "Quest" ADD CONSTRAINT "Quest_causeEventId_fkey" FOREIGN KEY ("causeEventId") REFERENCES "world_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;
