CREATE TABLE "time_query_definition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "projectId" TEXT REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "filters" JSONB NOT NULL,
    CHECK (NOT "shared" OR "projectId" IS NOT NULL)
);

CREATE UNIQUE INDEX "time_query_definition_organizationId_userId_nameKey_key"
    ON "time_query_definition"("organizationId", "userId", "nameKey");
CREATE UNIQUE INDEX "time_query_definition_organizationId_id_key" ON "time_query_definition"("organizationId", "id");
CREATE INDEX "time_query_definition_projectId_shared_idx" ON "time_query_definition"("projectId", "shared");
CREATE INDEX "time_query_definition_userId_idx" ON "time_query_definition"("userId");

CREATE TABLE "time_query_favorite" (
    "organizationId" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY ("organizationId", "queryId", "userId"),
    FOREIGN KEY ("organizationId", "queryId") REFERENCES "time_query_definition"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "time_query_favorite_userId_idx" ON "time_query_favorite"("userId");

-- Fail closed between rollout of the tables and the policy deployment.
ALTER TABLE "time_query_definition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_query_definition" FORCE ROW LEVEL SECURITY;
ALTER TABLE "time_query_favorite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_query_favorite" FORCE ROW LEVEL SECURITY;
