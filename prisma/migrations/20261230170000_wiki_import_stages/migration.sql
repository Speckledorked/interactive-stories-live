-- Large wikis import across several worker runs. The chosen page list is
-- saved so each run resumes at pagesDone instead of starting over.
ALTER TABLE "LoreImportJob" ADD COLUMN "plannedPages" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "LoreImportJob" ADD COLUMN "includeCategories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "LoreImportJob" ADD COLUMN "pagesSkipped" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "LoreImportJob" ADD COLUMN "reseedStartedAt" TIMESTAMP(3);
