-- migration-lint: allow unbatched-backfill — small config table; clearing duplicate role tags must run before building the unique index
-- migration-lint: allow blocking-index — small config table; partial unique index must be built in the same transaction after deduplication
UPDATE "project_repository_integration" AS dup
SET "roleTag" = NULL
WHERE dup."roleTag" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "project_repository_integration" AS kept
    WHERE kept."projectId" = dup."projectId"
      AND lower(kept."roleTag") = lower(dup."roleTag")
      AND (kept."createdAt", kept."id") < (dup."createdAt", dup."id")
  );

CREATE UNIQUE INDEX "project_repository_integration_projectId_roleTag_ci_uq"
  ON "project_repository_integration" ("projectId", lower("roleTag"))
  WHERE "roleTag" IS NOT NULL;
