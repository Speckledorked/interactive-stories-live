-- CreateEnum
CREATE TYPE "LieKind" AS ENUM ('FACTION_WEAK', 'FACTION_STRONG', 'SLANDER', 'COVER', 'OTHER');

-- CreateTable
CREATE TABLE "Lie" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "liarId" TEXT NOT NULL,
    "kind" "LieKind" NOT NULL DEFAULT 'OTHER',
    "npcId" TEXT,
    "characterId" TEXT,
    "factionId" TEXT,
    "claim" TEXT NOT NULL,
    "truth" TEXT NOT NULL,
    "motive" TEXT,
    "secretId" TEXT,
    "eventId" TEXT,
    "turnTold" INTEGER NOT NULL DEFAULT 0,
    "caughtTurn" INTEGER,
    "caughtHow" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Lie_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LieHearer" (
    "id" TEXT NOT NULL,
    "lieId" TEXT NOT NULL,
    "npcId" TEXT,
    "characterId" TEXT,
    "seenThrough" BOOLEAN NOT NULL DEFAULT false,
    "how" TEXT,
    "turnHeard" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LieHearer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Lie_campaignId_caughtTurn_idx" ON "Lie"("campaignId", "caughtTurn");

-- CreateIndex
CREATE INDEX "Lie_liarId_idx" ON "Lie"("liarId");

-- CreateIndex
CREATE INDEX "LieHearer_npcId_idx" ON "LieHearer"("npcId");

-- CreateIndex
CREATE INDEX "LieHearer_characterId_idx" ON "LieHearer"("characterId");

-- CreateIndex
CREATE UNIQUE INDEX "LieHearer_lieId_npcId_key" ON "LieHearer"("lieId", "npcId");

-- CreateIndex
CREATE UNIQUE INDEX "LieHearer_lieId_characterId_key" ON "LieHearer"("lieId", "characterId");

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_liarId_fkey" FOREIGN KEY ("liarId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_secretId_fkey" FOREIGN KEY ("secretId") REFERENCES "Secret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LieHearer" ADD CONSTRAINT "LieHearer_lieId_fkey" FOREIGN KEY ("lieId") REFERENCES "Lie"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LieHearer" ADD CONSTRAINT "LieHearer_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LieHearer" ADD CONSTRAINT "LieHearer_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma cannot express these.
ALTER TABLE "Lie" ADD CONSTRAINT "Lie_one_subject" CHECK (num_nonnulls("npcId", "characterId", "factionId") <= 1);
ALTER TABLE "LieHearer" ADD CONSTRAINT "LieHearer_one_person" CHECK (num_nonnulls("npcId", "characterId") = 1);
