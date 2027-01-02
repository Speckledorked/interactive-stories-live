-- Dice on the table are opt-in, off until the player asks.
ALTER TABLE "User" ADD COLUMN "showDiceTray" BOOLEAN NOT NULL DEFAULT false;

-- Where each character last saw or heard of an NPC.
CREATE TABLE "npc_sightings" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "npcId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "turnNumber" INTEGER NOT NULL,
    "how" TEXT NOT NULL,
    "distorted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "npc_sightings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "npc_sightings_characterId_npcId_key" ON "npc_sightings"("characterId", "npcId");
CREATE INDEX "npc_sightings_campaignId_idx" ON "npc_sightings"("campaignId");
CREATE INDEX "npc_sightings_locationId_idx" ON "npc_sightings"("locationId");

ALTER TABLE "npc_sightings" ADD CONSTRAINT "npc_sightings_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "npc_sightings" ADD CONSTRAINT "npc_sightings_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "npc_sightings" ADD CONSTRAINT "npc_sightings_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "npc_sightings" ADD CONSTRAINT "npc_sightings_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;
