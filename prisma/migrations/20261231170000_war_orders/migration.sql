-- Where a player leading a faction has sent its army. Null is wherever the war is.
ALTER TABLE "Faction" ADD COLUMN "armyOrderId" TEXT;
CREATE INDEX "Faction_armyOrderId_idx" ON "Faction"("armyOrderId");
ALTER TABLE "Faction" ADD CONSTRAINT "Faction_armyOrderId_fkey" FOREIGN KEY ("armyOrderId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The last offer of peace in a war, and whether it was turned down.
ALTER TABLE "War" ADD COLUMN "peaceOfferedById" TEXT;
ALTER TABLE "War" ADD COLUMN "peaceOfferedTurn" INTEGER;
ALTER TABLE "War" ADD COLUMN "peaceRefused" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "War_peaceOfferedById_idx" ON "War"("peaceOfferedById");
ALTER TABLE "War" ADD CONSTRAINT "War_peaceOfferedById_fkey" FOREIGN KEY ("peaceOfferedById") REFERENCES "Faction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
