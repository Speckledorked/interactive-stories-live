-- CreateEnum
CREATE TYPE "DebtOutcome" AS ENUM ('HONORED', 'REFUSED', 'IGNORED', 'FORGIVEN', 'LAPSED');

-- AlterTable
ALTER TABLE "Debt" ADD COLUMN "asks" TEXT,
ADD COLUMN "calledTurn" INTEGER,
ADD COLUMN "calledAtScene" INTEGER,
ADD COLUMN "calledToldAt" TIMESTAMP(3),
ADD COLUMN "outcome" "DebtOutcome";
