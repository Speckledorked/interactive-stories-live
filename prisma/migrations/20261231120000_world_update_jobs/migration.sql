-- CreateTable
CREATE TABLE "WorldUpdateJob" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "status" "ReseedJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "steps" JSONB NOT NULL,
    "startedBy" TEXT NOT NULL,
    "alertedStuckAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "WorldUpdateJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorldUpdateJob_campaignId_status_idx" ON "WorldUpdateJob"("campaignId", "status");

-- AddForeignKey
ALTER TABLE "WorldUpdateJob" ADD CONSTRAINT "WorldUpdateJob_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
