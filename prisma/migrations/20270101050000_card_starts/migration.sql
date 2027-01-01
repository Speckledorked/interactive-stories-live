-- Where each origin card begins: its rank, and what it can already do.
ALTER TABLE "CampaignArchetype" ADD COLUMN "startingTier" TEXT;
ALTER TABLE "CampaignArchetype" ADD COLUMN "startingCapabilityKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];
