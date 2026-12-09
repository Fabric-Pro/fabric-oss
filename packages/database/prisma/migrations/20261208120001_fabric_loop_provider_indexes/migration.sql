-- Separate migration: Postgres refuses to use a value added by ALTER TYPE ...
-- ADD VALUE inside the same transaction (55P04), and the previous migration
-- added AWAITING_APPROVAL to "CodingRunStatus" and LOOP to "CodingRunProvider".

-- Validate the kind check added NOT VALID in the previous migration. Every
-- existing row is a bridge row with its secret and profile, so it passes.
ALTER TABLE "project_remote_agent_server" VALIDATE CONSTRAINT "project_remote_agent_server_kind_check";

-- One active coding run per story now also counts AWAITING_APPROVAL (a Loop
-- run whose plan waits for a person) as active, so a second run cannot start
-- while the first waits.
-- migration-lint: allow blocking-index — the DROP and the CREATE UNIQUE below
-- must be one transaction (a window without the index would let two active runs
-- start), so CONCURRENTLY is not available. The index is PARTIAL over the active
-- statuses only (a handful of rows per project), so both the drop and the
-- rebuild are short; precedent 20260914210001.
-- migration-lint: allow destructive-without-marker — the index is recreated in
-- the same transaction with a superset of its statuses; nothing is lost.
DROP INDEX IF EXISTS "coding_run_one_active_per_story";
CREATE UNIQUE INDEX "coding_run_one_active_per_story"
  ON "coding_run" ("storyId")
  WHERE "status" IN ('QUEUED','STARTING','RUNNING','AWAITING_REVIEW','AWAITING_APPROVAL','PR_OPENED','DEMO_READY');

-- The notification route finds a Loop run by its server's project and the Loop
-- item's id.
-- migration-lint: allow blocking-index — PARTIAL over Loop runs only, which
-- this migration's release introduces, so it indexes no existing row and the
-- build is instant.
CREATE INDEX "coding_run_loop_item_idx"
  ON "coding_run" ("projectId", "providerSessionId")
  WHERE "provider" = 'LOOP';
