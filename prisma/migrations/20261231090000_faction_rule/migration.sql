-- CreateEnum
CREATE TYPE "FactionLawKind" AS ENUM ('HEAVY_DUES', 'LIGHT_DUES', 'CALL_TO_ARMS', 'MARTIAL_LAW', 'OPEN_COUNCIL', 'CLOSED_BORDERS', 'OPEN_BORDERS');

-- CreateEnum
CREATE TYPE "FactionMatterKind" AS ENUM ('PETITION', 'CHALLENGE');

-- CreateEnum
CREATE TYPE "FactionMatterOutcome" AS ENUM ('GRANTED', 'REFUSED', 'LAPSED', 'HELD', 'OUSTED', 'BOUGHT_OFF', 'CAST_OUT', 'STEPPED_DOWN');

-- CreateTable
CREATE TABLE "FactionLaw" (
    "id" TEXT NOT NULL,
    "factionId" TEXT NOT NULL,
    "kind" "FactionLawKind" NOT NULL,
    "turnEnacted" INTEGER NOT NULL DEFAULT 0,
    "turnRepealed" INTEGER,

    CONSTRAINT "FactionLaw_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FactionMatter" (
    "id" TEXT NOT NULL,
    "factionId" TEXT NOT NULL,
    "npcId" TEXT NOT NULL,
    "kind" "FactionMatterKind" NOT NULL,
    "law" "FactionLawKind",
    "repeal" BOOLEAN NOT NULL DEFAULT false,
    "turnRaised" INTEGER NOT NULL DEFAULT 0,
    "sceneRaised" INTEGER NOT NULL DEFAULT 0,
    "outcome" "FactionMatterOutcome",
    "turnSettled" INTEGER,
    "leaderToldAt" TIMESTAMP(3),

    CONSTRAINT "FactionMatter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FactionLaw_factionId_turnRepealed_idx" ON "FactionLaw"("factionId", "turnRepealed");

-- CreateIndex
CREATE INDEX "FactionMatter_factionId_outcome_idx" ON "FactionMatter"("factionId", "outcome");

-- CreateIndex
CREATE INDEX "FactionMatter_npcId_idx" ON "FactionMatter"("npcId");

-- AddForeignKey
ALTER TABLE "FactionLaw" ADD CONSTRAINT "FactionLaw_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FactionMatter" ADD CONSTRAINT "FactionMatter_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FactionMatter" ADD CONSTRAINT "FactionMatter_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma cannot express these: a law stands once, and one matter is open at a time.
CREATE UNIQUE INDEX "FactionLaw_standing" ON "FactionLaw"("factionId", "kind") WHERE "turnRepealed" IS NULL;
CREATE UNIQUE INDEX "FactionMatter_open" ON "FactionMatter"("factionId") WHERE "outcome" IS NULL;
