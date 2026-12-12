-- A Fabric Loop server behind NAT or on a private network keeps an outbound
-- connection to the portal (a signed long poll) instead of being reached at
-- a public address. Each request Fabric makes of it waits here until the
-- server collects it, and its answer until Fabric reads it; both are
-- encrypted, and a row lives for a minute at most.
--
-- Hand-written rather than generated, so unrelated drift between the migration
-- history and schema.prisma does not ride along.
--
-- Tenancy: the same project and connection-owner RLS policy as
-- "project_remote_agent_server" (scripts/apply-rls-direct.ts), with the
-- connection's projectId, userId and scope copied in, and the same tenant-db
-- registration. The relay route and the Temporal worker use the application
-- role.

-- CreateTable
CREATE TABLE "project_loop_relay_request" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'PRIVATE',
    "request" TEXT NOT NULL,
    "status" INTEGER,
    "response" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "project_loop_relay_request_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_loop_relay_request_scope_check" CHECK ("scope" IN ('PRIVATE', 'TEAM'))
);

-- CreateIndex
CREATE INDEX "project_loop_relay_request_connectionId_claimedAt_createdAt_idx" ON "project_loop_relay_request"("connectionId", "claimedAt", "createdAt");
CREATE INDEX "project_loop_relay_request_expiresAt_idx" ON "project_loop_relay_request"("expiresAt");
CREATE INDEX "project_loop_relay_request_userId_idx" ON "project_loop_relay_request"("userId");

-- AddForeignKey
ALTER TABLE "project_loop_relay_request" ADD CONSTRAINT "project_loop_relay_request_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_loop_relay_request" ADD CONSTRAINT "project_loop_relay_request_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "project_remote_agent_server"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A relay server's latest poll, by its own signed clock: a poll is taken only
-- if it is later, so a copied poll (a log, a proxy) collects nothing.
ALTER TABLE "project_remote_agent_server" ADD COLUMN "loopRelayPolledAt" TIMESTAMP(3);

ALTER TABLE "project_loop_relay_request" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_loop_relay_request" FORCE ROW LEVEL SECURITY;
