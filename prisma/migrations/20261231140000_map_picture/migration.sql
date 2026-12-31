-- CreateTable
CREATE TABLE "MapPicture" (
    "campaignId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "scale" DOUBLE PRECISION NOT NULL,
    "names" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MapPicture_pkey" PRIMARY KEY ("campaignId")
);

-- AddForeignKey
ALTER TABLE "MapPicture" ADD CONSTRAINT "MapPicture_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
