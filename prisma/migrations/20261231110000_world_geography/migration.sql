-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "mapSeas" JSONB;

-- AlterTable
ALTER TABLE "Location" ADD COLUMN     "landmass" TEXT,
ADD COLUMN     "region" TEXT,
ADD COLUMN     "terrain" TEXT;

-- AlterTable
ALTER TABLE "LoreImportJob" ADD COLUMN     "essentialPages" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pageKinds" JSONB NOT NULL DEFAULT '{}';

