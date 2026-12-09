-- CreateTable
CREATE TABLE "project_overview_settings" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "refreshMode" TEXT NOT NULL,
    "changedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_overview_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_overview_item" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "classification" TEXT NOT NULL DEFAULT 'NONE',
    "horizon" TEXT,
    "origin" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "confidence" DOUBLE PRECISION,
    "rationale" TEXT,
    "evidence" JSONB,
    "sourceRecommendationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_overview_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_overview_refresh_run" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "modeOverridden" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedById" TEXT,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "errorCode" TEXT,
    "sectionOutcomes" JSONB,
    "sourceCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "workflowId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_overview_refresh_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_overview_recommendation" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetItemId" TEXT,
    "targetLabelSnapshot" TEXT,
    "baseRevision" INTEGER,
    "baseDescriptionHash" TEXT,
    "proposedValue" JSONB,
    "flagDetail" JSONB,
    "rationale" TEXT,
    "confidence" DOUBLE PRECISION,
    "evidence" JSONB,
    "identityKey" TEXT NOT NULL,
    "firstRunId" TEXT,
    "lastRunId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "statusReason" TEXT,
    "decision" TEXT,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionActorType" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_overview_recommendation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_overview_settings_projectId_key" ON "project_overview_settings"("projectId");

-- CreateIndex
CREATE INDEX "project_overview_settings_organizationId_idx" ON "project_overview_settings"("organizationId");

-- CreateIndex
CREATE INDEX "project_overview_settings_changedById_idx" ON "project_overview_settings"("changedById");

-- CreateIndex
CREATE INDEX "project_overview_item_projectId_section_position_idx" ON "project_overview_item"("projectId", "section", "position");

-- CreateIndex
CREATE INDEX "project_overview_item_organizationId_idx" ON "project_overview_item"("organizationId");

-- CreateIndex
CREATE INDEX "project_overview_item_sourceRecommendationId_idx" ON "project_overview_item"("sourceRecommendationId");

-- CreateIndex
CREATE UNIQUE INDEX "project_overview_item_id_projectId_key" ON "project_overview_item"("id", "projectId");

-- CreateIndex
CREATE INDEX "project_overview_refresh_run_projectId_startedAt_idx" ON "project_overview_refresh_run"("projectId", "startedAt");

-- CreateIndex
CREATE INDEX "project_overview_refresh_run_organizationId_idx" ON "project_overview_refresh_run"("organizationId");

-- CreateIndex
CREATE INDEX "project_overview_refresh_run_startedById_idx" ON "project_overview_refresh_run"("startedById");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_projectId_status_updatedAt_idx" ON "project_overview_recommendation"("projectId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_projectId_identityKey_idx" ON "project_overview_recommendation"("projectId", "identityKey");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_targetItemId_idx" ON "project_overview_recommendation"("targetItemId");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_organizationId_idx" ON "project_overview_recommendation"("organizationId");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_firstRunId_idx" ON "project_overview_recommendation"("firstRunId");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_lastRunId_idx" ON "project_overview_recommendation"("lastRunId");

-- CreateIndex
CREATE INDEX "project_overview_recommendation_decidedById_idx" ON "project_overview_recommendation"("decidedById");

-- AddForeignKey
ALTER TABLE "project_overview_settings" ADD CONSTRAINT "project_overview_settings_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_settings" ADD CONSTRAINT "project_overview_settings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_settings" ADD CONSTRAINT "project_overview_settings_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_item" ADD CONSTRAINT "project_overview_item_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_item" ADD CONSTRAINT "project_overview_item_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_item" ADD CONSTRAINT "project_overview_item_sourceRecommendationId_fkey" FOREIGN KEY ("sourceRecommendationId") REFERENCES "project_overview_recommendation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_refresh_run" ADD CONSTRAINT "project_overview_refresh_run_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_refresh_run" ADD CONSTRAINT "project_overview_refresh_run_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_refresh_run" ADD CONSTRAINT "project_overview_refresh_run_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_recommendation" ADD CONSTRAINT "project_overview_recommendation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_recommendation" ADD CONSTRAINT "project_overview_recommendation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_recommendation" ADD CONSTRAINT "project_overview_recommendation_firstRunId_fkey" FOREIGN KEY ("firstRunId") REFERENCES "project_overview_refresh_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_recommendation" ADD CONSTRAINT "project_overview_recommendation_lastRunId_fkey" FOREIGN KEY ("lastRunId") REFERENCES "project_overview_refresh_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_overview_recommendation" ADD CONSTRAINT "project_overview_recommendation_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey (hand-edited)
-- A recommendation's target is a composite reference on item AND project, so
-- it can never name another project's item, and removing the item nulls only
-- "targetItemId". Prisma generates SET NULL over both columns, which would
-- try to null NOT NULL "projectId" and make deleting an item FAIL; the column
-- list (PostgreSQL 15+) is the fix. MATCH SIMPLE (the default) leaves a row
-- with no target unconstrained. schema.prisma declares the constraint as an
-- @ignore'd relation so Migrate keeps it; Prisma does not compare the column
-- list, so scripts/assert-handwritten-constraints.sql guards it.
-- IF `prisma migrate dev` EVER PROPOSES ALTERING OR DROPPING THIS CONSTRAINT,
-- delete that statement from the generated migration.
ALTER TABLE "project_overview_recommendation"
    ADD CONSTRAINT "project_overview_recommendation_target_item_fkey"
    FOREIGN KEY ("targetItemId", "projectId")
    REFERENCES "project_overview_item"("id", "projectId")
    ON DELETE SET NULL ("targetItemId")
    ON UPDATE CASCADE;

-- Hand-written partial unique indexes. Prisma reads none of them, so they are
-- documented on their models in schema.prisma instead of declared there, and
-- scripts/assert-handwritten-constraints.sql checks each one's shape. They
-- back invariants the project row lock also protects, because a second
-- starter (scheduled refresh) is planned and the lock alone would not hold.

-- At most one running refresh per project.
CREATE UNIQUE INDEX "project_overview_refresh_run_one_running" ON "project_overview_refresh_run"("projectId") WHERE "status" = 'RUNNING';

-- At most one undecided recommendation per identity within a project.
CREATE UNIQUE INDEX "project_overview_recommendation_pending_identity" ON "project_overview_recommendation"("projectId", "identityKey") WHERE "status" = 'PENDING';

-- At most one undecided recommendation per item.
CREATE UNIQUE INDEX "project_overview_recommendation_pending_target" ON "project_overview_recommendation"("targetItemId") WHERE "status" = 'PENDING';
