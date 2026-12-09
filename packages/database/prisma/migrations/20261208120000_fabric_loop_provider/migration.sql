-- A coding run can be delegated to a Fabric Loop server: one Loop item per run,
-- with an optional wait for a person's approval of its plan.
--
-- Additive only. Existing remote servers read as SESSIONS_BRIDGE and keep every
-- column they have. A Loop server keeps no secret on this table (ADR-026): its
-- API token is a `credential` row referenced by "credentialId", with no foreign
-- key, like "project_repository_integration"."credentialId", so a deleted or
-- revoked credential is refused when it is resolved and never blocks a cascade.
-- "encryptedNotifySecret" is the inbound secret its signed notifications are
-- checked with.
--
-- The new enum values are used by indexes and checks only in the next
-- migration: Postgres refuses a value added by ALTER TYPE ... ADD VALUE in the
-- same transaction (55P04).
--
-- Hand-written rather than generated, so unrelated drift between the migration
-- history and schema.prisma does not ride along.
--
-- Tenancy: no new table. "project_remote_agent_server" keeps its project and
-- connection-owner RLS policy (scripts/apply-rls-direct.ts), which covers the
-- new columns.

-- AlterEnum
ALTER TYPE "CodingRunStatus" ADD VALUE 'AWAITING_APPROVAL' AFTER 'AWAITING_REVIEW';
ALTER TYPE "CodingRunProvider" ADD VALUE 'LOOP';

-- CreateEnum
CREATE TYPE "RemoteAgentServerKind" AS ENUM ('SESSIONS_BRIDGE', 'FABRIC_LOOP');

-- AlterTable
ALTER TABLE "project_remote_agent_server" ADD COLUMN "kind" "RemoteAgentServerKind" NOT NULL DEFAULT 'SESSIONS_BRIDGE';
ALTER TABLE "project_remote_agent_server" ADD COLUMN "credentialId" TEXT;
ALTER TABLE "project_remote_agent_server" ADD COLUMN "encryptedNotifySecret" TEXT;
ALTER TABLE "project_remote_agent_server" ALTER COLUMN "profileId" DROP NOT NULL;
ALTER TABLE "project_remote_agent_server" ALTER COLUMN "encryptedSecret" DROP NOT NULL;

-- Each kind has the columns it needs, and a Loop server never holds the
-- bridge's secret. Added NOT VALID and validated in the next migration, so the
-- table is not locked while its existing rows (all bridge rows) are scanned.
ALTER TABLE "project_remote_agent_server" ADD CONSTRAINT "project_remote_agent_server_kind_check" CHECK (
  ("kind" = 'SESSIONS_BRIDGE' AND "encryptedSecret" IS NOT NULL AND "profileId" IS NOT NULL)
  OR ("kind" = 'FABRIC_LOOP' AND "credentialId" IS NOT NULL AND "encryptedNotifySecret" IS NOT NULL AND "encryptedSecret" IS NULL)
) NOT VALID;

-- CreateIndex
-- migration-lint: allow blocking-index — "project_remote_agent_server" holds a
-- handful of rows per project (one per connected server), so the build is
-- instant; CONCURRENTLY cannot run inside the migration's transaction.
CREATE INDEX "project_remote_agent_server_credentialId_idx" ON "project_remote_agent_server"("credentialId");
