-- Copy AI files (specs/2026-12-01-copy-ai-files): a consolidation can copy
-- instead of move, and a copy records its one-way syncs. Additive only.

-- CreateEnum
CREATE TYPE "InstructionConsolidationMode" AS ENUM ('MOVE', 'COPY');

-- CreateEnum
CREATE TYPE "InstructionConsolidationSyncStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- AlterTable
ALTER TABLE "instruction_consolidation" ADD COLUMN     "lastSyncChanged" INTEGER,
ADD COLUMN     "lastSyncDeleted" INTEGER,
ADD COLUMN     "lastSyncedAt" TIMESTAMP(3),
ADD COLUMN     "lastSyncedCommitSha" TEXT,
ADD COLUMN     "lastSyncedSourceSha" TEXT,
ADD COLUMN     "mode" "InstructionConsolidationMode" NOT NULL DEFAULT 'MOVE',
ADD COLUMN     "syncCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "syncError" TEXT,
ADD COLUMN     "syncStatus" "InstructionConsolidationSyncStatus";

