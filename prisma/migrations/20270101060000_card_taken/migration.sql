-- An origin card is for one character. Once taken it is put away, and another written for its place.
ALTER TABLE "CampaignArchetype" ADD COLUMN "takenAt" TIMESTAMP(3);
ALTER TABLE "CampaignArchetype" ADD COLUMN "replacedAt" TIMESTAMP(3);

-- Cards somebody already plays. Which card a character came from was never kept, but what it gave them was.
UPDATE "CampaignArchetype" a SET "takenAt" = CURRENT_TIMESTAMP
WHERE COALESCE(a."startingGear"->>'weapon', '') <> '' AND EXISTS (
  SELECT 1 FROM "Character" c
  WHERE c."campaignId" = a."campaignId"
    AND c.equipment->>'weapon' = a."startingGear"->>'weapon'
    AND COALESCE(c.equipment->>'armor', '') = COALESCE(a."startingGear"->>'armor', '')
    AND COALESCE(c.equipment->>'misc', '') = COALESCE(a."startingGear"->>'misc', '')
);
