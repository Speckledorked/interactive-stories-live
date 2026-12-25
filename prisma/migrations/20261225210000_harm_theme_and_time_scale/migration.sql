-- Per-campaign naming for the harm track, matching corruptionTheme.
-- Null means fall back to the built-in wording; nothing is backfilled.
ALTER TABLE "Campaign" ADD COLUMN "harmTheme" JSONB;

-- In-game hours per real hour. Null means the global default.
ALTER TABLE "Campaign" ADD COLUMN "timeScaleHoursPerRealHour" DOUBLE PRECISION;
