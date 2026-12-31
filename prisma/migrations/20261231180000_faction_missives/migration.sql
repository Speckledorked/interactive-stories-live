-- Letters a player writes to the faction they lead. Read and acted on when they arrive.
CREATE TABLE "FactionMissive" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "factionId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "turnSent" INTEGER NOT NULL DEFAULT 0,
    "turnDue" INTEGER NOT NULL DEFAULT 0,
    "turnRead" INTEGER,
    "answeredBy" TEXT,
    "answer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FactionMissive_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FactionMissive_campaignId_turnRead_turnDue_idx" ON "FactionMissive"("campaignId", "turnRead", "turnDue");
CREATE INDEX "FactionMissive_factionId_createdAt_idx" ON "FactionMissive"("factionId", "createdAt");
CREATE INDEX "FactionMissive_characterId_idx" ON "FactionMissive"("characterId");
ALTER TABLE "FactionMissive" ADD CONSTRAINT "FactionMissive_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FactionMissive" ADD CONSTRAINT "FactionMissive_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FactionMissive" ADD CONSTRAINT "FactionMissive_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
