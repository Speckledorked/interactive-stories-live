-- A secret held over somebody: what was asked for it, and how they answered.
-- CreateEnum
CREATE TYPE "LeverageWant" AS ENUM ('COIN', 'LAW', 'OFFICE', 'TRUCE', 'SECRET', 'FAVOR');

-- CreateEnum
CREATE TYPE "LeverageStatus" AS ENUM ('PRESSED', 'GAVE_IN', 'DEFIED', 'CARRIED_OUT', 'BACKED_DOWN', 'LAPSED');

-- CreateTable
CREATE TABLE "Leverage" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "secretId" TEXT NOT NULL,
    "holderNpcId" TEXT,
    "holderCharacterId" TEXT,
    "targetNpcId" TEXT,
    "targetCharacterId" TEXT,
    "want" "LeverageWant" NOT NULL,
    "amount" INTEGER,
    "law" "FactionLawKind",
    "repeal" BOOLEAN NOT NULL DEFAULT false,
    "terms" TEXT,
    "status" "LeverageStatus" NOT NULL DEFAULT 'PRESSED',
    "turnPressed" INTEGER NOT NULL DEFAULT 0,
    "sceneRaised" INTEGER NOT NULL DEFAULT 0,
    "turnSettled" INTEGER,
    "toldAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Leverage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Leverage_campaignId_status_idx" ON "Leverage"("campaignId", "status");

-- CreateIndex
CREATE INDEX "Leverage_secretId_idx" ON "Leverage"("secretId");

-- CreateIndex
CREATE INDEX "Leverage_holderNpcId_idx" ON "Leverage"("holderNpcId");

-- CreateIndex
CREATE INDEX "Leverage_holderCharacterId_idx" ON "Leverage"("holderCharacterId");

-- CreateIndex
CREATE INDEX "Leverage_targetNpcId_idx" ON "Leverage"("targetNpcId");

-- CreateIndex
CREATE INDEX "Leverage_targetCharacterId_idx" ON "Leverage"("targetCharacterId");

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_secretId_fkey" FOREIGN KEY ("secretId") REFERENCES "Secret"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_holderNpcId_fkey" FOREIGN KEY ("holderNpcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_holderCharacterId_fkey" FOREIGN KEY ("holderCharacterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_targetNpcId_fkey" FOREIGN KEY ("targetNpcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Leverage" ADD CONSTRAINT "Leverage_targetCharacterId_fkey" FOREIGN KEY ("targetCharacterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

