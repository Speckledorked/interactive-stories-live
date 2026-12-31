-- AlterTable
ALTER TABLE "Location" ADD COLUMN     "mapX" DOUBLE PRECISION,
ADD COLUMN     "mapY" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "Army" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "factionId" TEXT NOT NULL,
    "warId" TEXT,
    "locationId" TEXT NOT NULL,
    "nextLocationId" TEXT,
    "roadLeft" INTEGER NOT NULL DEFAULT 0,
    "roadLength" INTEGER NOT NULL DEFAULT 0,
    "turnRaised" INTEGER NOT NULL,
    "turnArrived" INTEGER,

    CONSTRAINT "Army_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Army_factionId_key" ON "Army"("factionId");

-- CreateIndex
CREATE INDEX "Army_campaignId_idx" ON "Army"("campaignId");

-- CreateIndex
CREATE INDEX "Army_warId_idx" ON "Army"("warId");

-- CreateIndex
CREATE INDEX "Army_locationId_idx" ON "Army"("locationId");

-- CreateIndex
CREATE INDEX "Army_nextLocationId_idx" ON "Army"("nextLocationId");

-- AddForeignKey
ALTER TABLE "Army" ADD CONSTRAINT "Army_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Army" ADD CONSTRAINT "Army_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Army" ADD CONSTRAINT "Army_warId_fkey" FOREIGN KEY ("warId") REFERENCES "War"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Army" ADD CONSTRAINT "Army_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Army" ADD CONSTRAINT "Army_nextLocationId_fkey" FOREIGN KEY ("nextLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

