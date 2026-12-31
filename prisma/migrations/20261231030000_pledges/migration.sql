-- CreateEnum
CREATE TYPE "PledgeStatus" AS ENUM ('OPEN', 'KEPT', 'BROKEN', 'RELEASED');

-- CreateTable
CREATE TABLE "Pledge" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "toName" TEXT,
    "toNpcId" TEXT,
    "toFactionId" TEXT,
    "description" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 2,
    "status" "PledgeStatus" NOT NULL DEFAULT 'OPEN',
    "outcome" TEXT,
    "dueAtHours" DOUBLE PRECISION,
    "overdueSince" INTEGER,
    "turnMade" INTEGER NOT NULL DEFAULT 0,
    "turnSettled" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pledge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pledge_campaignId_status_idx" ON "Pledge"("campaignId", "status");

-- CreateIndex
CREATE INDEX "Pledge_characterId_idx" ON "Pledge"("characterId");

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_toNpcId_fkey" FOREIGN KEY ("toNpcId") REFERENCES "NPC"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_toFactionId_fkey" FOREIGN KEY ("toFactionId") REFERENCES "Faction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Promises already made move out of the character's JSON. Whoever they were
-- made to was only ever in the wording, so look for a name there: a person
-- first, then a faction, the longest name winning.
INSERT INTO "Pledge" ("id", "campaignId", "characterId", "toName", "toNpcId", "toFactionId", "description", "status", "turnMade", "turnSettled")
SELECT gen_random_uuid()::text, p."campaignId", p."characterId", COALESCE(npc."name", faction."name"),
       npc."id", CASE WHEN npc."id" IS NULL THEN faction."id" END,
       p."text", CASE WHEN p."resolved" THEN 'RELEASED' ELSE 'OPEN' END::"PledgeStatus", p."since", p."settled"
FROM (
  SELECT c."campaignId", c."id" AS "characterId",
         trim(CASE jsonb_typeof(e) WHEN 'string' THEN e #>> '{}' ELSE e ->> 'text' END) AS "text",
         COALESCE(e ->> 'status', '') = 'resolved' AS "resolved",
         CASE WHEN jsonb_typeof(e -> 'since') = 'number' THEN (e ->> 'since')::float::int ELSE 0 END AS "since",
         CASE WHEN jsonb_typeof(e -> 'resolvedAt') = 'number' THEN (e ->> 'resolvedAt')::float::int END AS "settled"
  FROM "Character" c
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(c."consequences" -> 'promises') = 'array' THEN c."consequences" -> 'promises' ELSE '[]'::jsonb END
  ) e
  WHERE jsonb_typeof(e) IN ('string', 'object')
) p
LEFT JOIN LATERAL (
  SELECT n."id", n."name" FROM "NPC" n
  WHERE n."campaignId" = p."campaignId" AND length(n."name") > 2 AND position(lower(n."name") IN lower(p."text")) > 0
  ORDER BY length(n."name") DESC, n."id" LIMIT 1
) npc ON true
LEFT JOIN LATERAL (
  SELECT f."id", f."name" FROM "Faction" f
  WHERE f."campaignId" = p."campaignId" AND length(f."name") > 2 AND position(lower(f."name") IN lower(p."text")) > 0
  ORDER BY length(f."name") DESC, f."id" LIMIT 1
) faction ON true
WHERE COALESCE(p."text", '') <> '';

UPDATE "Character" SET "consequences" = "consequences" - 'promises'
WHERE jsonb_typeof("consequences") = 'object' AND "consequences" ? 'promises';

-- Enemies made in play were saved under "enemys", which no sheet ever read.
UPDATE "Character" SET "consequences" = ("consequences" - 'enemys') || jsonb_build_object('enemies',
  CASE WHEN jsonb_typeof("consequences" -> 'enemies') = 'array' THEN "consequences" -> 'enemies' ELSE '[]'::jsonb END || ("consequences" -> 'enemys'))
WHERE jsonb_typeof("consequences") = 'object' AND jsonb_typeof("consequences" -> 'enemys') = 'array';
