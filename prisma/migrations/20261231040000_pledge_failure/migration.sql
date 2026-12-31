-- AlterEnum
ALTER TYPE "PledgeStatus" ADD VALUE 'FAILED';

-- AlterTable
ALTER TABLE "Pledge" ADD COLUMN     "aboutIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "atFault" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "checkedTurn" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "endedByEventId" TEXT,
ADD COLUMN     "needsNpcId" TEXT,
ADD COLUMN     "sinceTurn" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "toUnaware" BOOLEAN NOT NULL DEFAULT false;

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_needsNpcId_fkey" FOREIGN KEY ("needsNpcId") REFERENCES "NPC"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Promises already made are weighed against what is heard from now on.
UPDATE "Pledge" p
SET "sinceTurn" = m."simulationTurn", "checkedTurn" = m."simulationTurn"
FROM "WorldMeta" m
WHERE m."campaignId" = p."campaignId";
