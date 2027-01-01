-- A first quest that shows new players around their world. Only ever read
-- before a world's first scene, so worlds already being played are unaffected.
ALTER TABLE "Campaign" ADD COLUMN "openingQuest" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Quest" ADD COLUMN "teaches" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
