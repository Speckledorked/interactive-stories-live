-- AlterTable
ALTER TABLE "Debt" ADD COLUMN     "lawId" TEXT,
ADD COLUMN     "toldAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Debt_lawId_idx" ON "Debt"("lawId");

-- CreateIndex
CREATE UNIQUE INDEX "Debt_characterId_lawId_key" ON "Debt"("characterId", "lawId");

-- AddForeignKey
ALTER TABLE "Debt" ADD CONSTRAINT "Debt_lawId_fkey" FOREIGN KEY ("lawId") REFERENCES "FactionLaw"("id") ON DELETE SET NULL ON UPDATE CASCADE;

