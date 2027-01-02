-- How a queued turn was asked for: without waiting for everybody, and as the
-- last one of its scene.
ALTER TABLE "ResolutionJob" ADD COLUMN "force" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ResolutionJob" ADD COLUMN "ending" BOOLEAN NOT NULL DEFAULT false;
