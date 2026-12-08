-- Generate-prototype runs (Fizzy #2611).
--
-- Schema delta:
--   * PrototypeRunStatus (new) — lifecycle of one generation run.
--   * prototype_run (new) — the run ledger a client polls; the generated
--     prototype itself is an ordinary frame row. organizationId is NOT NULL
--     (ADR-018); RLS is applied by apply-rls-direct.ts ("user_owned").
--   * project.usesFabricUiKit (new, NOT NULL DEFAULT false) — a constant
--     default, so the ADD COLUMN is a metadata-only change with no rewrite.

-- CreateEnum
CREATE TYPE "PrototypeRunStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "project" ADD COLUMN     "usesFabricUiKit" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "prototype_run" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "status" "PrototypeRunStatus" NOT NULL DEFAULT 'PENDING',
    "idea" TEXT,
    "styleSource" TEXT,
    "styleReason" TEXT,
    "defaultedFields" JSONB,
    "designDocumentId" TEXT,
    "frameId" TEXT,
    "error" TEXT,
    "workflowId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prototype_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prototype_run_projectId_storyId_startedAt_idx" ON "prototype_run"("projectId", "storyId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "prototype_run_status_idx" ON "prototype_run"("status");

-- CreateIndex
CREATE INDEX "prototype_run_organizationId_idx" ON "prototype_run"("organizationId");

-- CreateIndex
CREATE INDEX "prototype_run_userId_idx" ON "prototype_run"("userId");

-- AddForeignKey
ALTER TABLE "prototype_run" ADD CONSTRAINT "prototype_run_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prototype_run" ADD CONSTRAINT "prototype_run_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prototype_run" ADD CONSTRAINT "prototype_run_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prototype_run" ADD CONSTRAINT "prototype_run_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "user_story"("id") ON DELETE CASCADE ON UPDATE CASCADE;

