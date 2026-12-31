-- CreateTable
CREATE TABLE "place_knowledge" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "asOfTurn" INTEGER,
    "visited" BOOLEAN NOT NULL DEFAULT false,
    "conditionScore" INTEGER,
    "population" INTEGER,
    "ownerFactionId" TEXT,
    "isContested" BOOLEAN NOT NULL DEFAULT false,
    "shutRoutes" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "place_knowledge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "place_knowledge_campaignId_idx" ON "place_knowledge"("campaignId");

-- CreateIndex
CREATE INDEX "place_knowledge_locationId_idx" ON "place_knowledge"("locationId");

-- CreateIndex
CREATE UNIQUE INDEX "place_knowledge_characterId_locationId_key" ON "place_knowledge"("characterId", "locationId");

-- AddForeignKey
ALTER TABLE "place_knowledge" ADD CONSTRAINT "place_knowledge_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_knowledge" ADD CONSTRAINT "place_knowledge_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_knowledge" ADD CONSTRAINT "place_knowledge_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Everybody already playing keeps the map they can see today.
INSERT INTO "place_knowledge" ("id", "campaignId", "characterId", "locationId", "asOfTurn", "visited", "conditionScore", "population", "ownerFactionId", "isContested", "shutRoutes")
SELECT 'pk_' || md5(c."id" || ':' || l."id"), c."campaignId", c."id", l."id", COALESCE(w."simulationTurn", 0), COALESCE(c."locationId" = l."id", false),
       l."conditionScore", l."population", l."ownerFactionId", l."isContested",
       COALESCE((SELECT array_agg(r."id") FROM "SupplyRoute" r WHERE r."isBlockaded" AND l."id" IN (r."fromLocationId", r."toLocationId")), ARRAY[]::TEXT[])
FROM "Character" c
JOIN "Location" l ON l."campaignId" = c."campaignId" AND l."isDiscovered"
LEFT JOIN "WorldMeta" w ON w."campaignId" = c."campaignId"
WHERE c."isAlive";
