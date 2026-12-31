-- Roads over rough ground take longer (src/lib/game/terrain.ts). Those laid
-- from now on are measured that way; these were laid before.
WITH ground(terrain, slow) AS (
  VALUES ('forest', 1.4), ('hills', 1.4), ('island', 1.5), ('underground', 1.5), ('desert', 1.6),
         ('sky', 1.6), ('snow', 1.8), ('swamp', 1.8), ('mountains', 2.0)
)
UPDATE "LocationAdjacency" AS road
SET "distance" = LEAST(15, GREATEST(1, ROUND(road."distance" * (COALESCE(ga.slow, 1) + COALESCE(gb.slow, 1)) / 2)))::int
FROM "Location" a
LEFT JOIN ground ga ON ga.terrain = a."terrain",
"Location" b
LEFT JOIN ground gb ON gb.terrain = b."terrain"
WHERE a."id" = road."locationAId" AND b."id" = road."locationBId"
  AND (ga.slow IS NOT NULL OR gb.slow IS NOT NULL);
