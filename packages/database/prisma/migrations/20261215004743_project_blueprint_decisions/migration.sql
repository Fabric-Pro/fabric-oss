-- CreateTable
CREATE TABLE "project_blueprint_decision" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "snapshot" JSONB,
    "requiredVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_blueprint_decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_blueprint_decision_organizationId_projectId_idx" ON "project_blueprint_decision"("organizationId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "project_blueprint_decision_projectId_version_key" ON "project_blueprint_decision"("projectId", "version");

-- AddForeignKey
ALTER TABLE "project_blueprint_decision" ADD CONSTRAINT "project_blueprint_decision_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
