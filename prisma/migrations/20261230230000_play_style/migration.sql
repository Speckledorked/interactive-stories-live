-- Which rules a campaign plays by. Existing campaigns keep today's.
ALTER TABLE "Campaign" ADD COLUMN "playStyle" TEXT NOT NULL DEFAULT 'standard';
