-- A character somebody deleted, kept whole for a while so it can be put back.
CREATE TABLE "DeletedCharacter" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deletedById" TEXT,
    "name" TEXT NOT NULL,
    "contents" JSONB NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeletedCharacter_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeletedCharacter_campaignId_deletedAt_idx" ON "DeletedCharacter"("campaignId", "deletedAt");
CREATE INDEX "DeletedCharacter_deletedAt_idx" ON "DeletedCharacter"("deletedAt");

ALTER TABLE "DeletedCharacter" ADD CONSTRAINT "DeletedCharacter_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeletedCharacter" ADD CONSTRAINT "DeletedCharacter_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeletedCharacter" ADD CONSTRAINT "DeletedCharacter_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
