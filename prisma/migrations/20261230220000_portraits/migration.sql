-- Painted portraits for player characters and NPCs.
ALTER TABLE "Character" ADD COLUMN "portraitUrl" TEXT;
ALTER TABLE "Character" ADD COLUMN "portraitStatus" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "Character" ADD COLUMN "portraitRequestedAt" TIMESTAMP(3);

ALTER TABLE "NPC" ADD COLUMN "portraitUrl" TEXT;
ALTER TABLE "NPC" ADD COLUMN "portraitStatus" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "NPC" ADD COLUMN "portraitRequestedAt" TIMESTAMP(3);
