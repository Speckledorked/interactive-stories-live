-- CreateEnum
CREATE TYPE "PactKind" AS ENUM ('TRUCE', 'AID', 'GUARANTEE');

-- CreateEnum
CREATE TYPE "PactStatus" AS ENUM ('OFFERED', 'STANDING', 'KEPT', 'BROKEN', 'REFUSED', 'ENDED');

-- CreateTable
CREATE TABLE "Pact" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" "PactKind" NOT NULL,
    "byFactionId" TEXT NOT NULL,
    "toFactionId" TEXT NOT NULL,
    "status" "PactStatus" NOT NULL DEFAULT 'STANDING',
    "sinceTurn" INTEGER NOT NULL DEFAULT 0,
    "untilTurn" INTEGER NOT NULL DEFAULT 0,
    "turnSettled" INTEGER,
    "brokenById" TEXT,
    "calledId" TEXT,
    "calledTurn" INTEGER,
    "calledAtScene" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NpcPledge" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "npcId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 2,
    "status" "PledgeStatus" NOT NULL DEFAULT 'OPEN',
    "outcome" TEXT,
    "dueAtHours" DOUBLE PRECISION,
    "dueSince" INTEGER,
    "turnMade" INTEGER NOT NULL DEFAULT 0,
    "turnSettled" INTEGER,
    "sceneMadeId" TEXT,
    "sceneSettledId" TEXT,
    "toldAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NpcPledge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pact_campaignId_status_idx" ON "Pact"("campaignId", "status");

-- CreateIndex
CREATE INDEX "Pact_byFactionId_idx" ON "Pact"("byFactionId");

-- CreateIndex
CREATE INDEX "Pact_toFactionId_idx" ON "Pact"("toFactionId");

-- CreateIndex
CREATE INDEX "NpcPledge_campaignId_status_idx" ON "NpcPledge"("campaignId", "status");

-- CreateIndex
CREATE INDEX "NpcPledge_characterId_status_idx" ON "NpcPledge"("characterId", "status");

-- CreateIndex
CREATE INDEX "NpcPledge_npcId_idx" ON "NpcPledge"("npcId");

-- AddForeignKey
ALTER TABLE "Pact" ADD CONSTRAINT "Pact_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pact" ADD CONSTRAINT "Pact_byFactionId_fkey" FOREIGN KEY ("byFactionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pact" ADD CONSTRAINT "Pact_toFactionId_fkey" FOREIGN KEY ("toFactionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NpcPledge" ADD CONSTRAINT "NpcPledge_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NpcPledge" ADD CONSTRAINT "NpcPledge_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NpcPledge" ADD CONSTRAINT "NpcPledge_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

