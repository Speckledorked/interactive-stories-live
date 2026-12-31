-- CreateTable
CREATE TABLE "Secret" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "npcId" TEXT,
    "characterId" TEXT,
    "factionId" TEXT,
    "content" TEXT NOT NULL,
    "trueIdentity" TEXT,
    "weight" INTEGER NOT NULL DEFAULT 2,
    "turnCreated" INTEGER NOT NULL DEFAULT 0,
    "exposedTurn" INTEGER,
    "exposedHow" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Secret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecretKnower" (
    "id" TEXT NOT NULL,
    "secretId" TEXT NOT NULL,
    "npcId" TEXT,
    "characterId" TEXT,
    "suspects" BOOLEAN NOT NULL DEFAULT false,
    "how" TEXT,
    "subjectAware" BOOLEAN NOT NULL DEFAULT false,
    "turnLearned" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SecretKnower_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Secret_campaignId_exposedTurn_idx" ON "Secret"("campaignId", "exposedTurn");

-- CreateIndex
CREATE INDEX "SecretKnower_npcId_idx" ON "SecretKnower"("npcId");

-- CreateIndex
CREATE INDEX "SecretKnower_characterId_idx" ON "SecretKnower"("characterId");

-- CreateIndex
CREATE UNIQUE INDEX "SecretKnower_secretId_npcId_key" ON "SecretKnower"("secretId", "npcId");

-- CreateIndex
CREATE UNIQUE INDEX "SecretKnower_secretId_characterId_key" ON "SecretKnower"("secretId", "characterId");

-- AddForeignKey
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_factionId_fkey" FOREIGN KEY ("factionId") REFERENCES "Faction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretKnower" ADD CONSTRAINT "SecretKnower_secretId_fkey" FOREIGN KEY ("secretId") REFERENCES "Secret"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretKnower" ADD CONSTRAINT "SecretKnower_npcId_fkey" FOREIGN KEY ("npcId") REFERENCES "NPC"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretKnower" ADD CONSTRAINT "SecretKnower_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma cannot express these: whose it is, and who knows, is one person.
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_one_subject" CHECK (num_nonnulls("npcId", "characterId", "factionId") <= 1);
ALTER TABLE "SecretKnower" ADD CONSTRAINT "SecretKnower_one_person" CHECK (num_nonnulls("npcId", "characterId") = 1);
