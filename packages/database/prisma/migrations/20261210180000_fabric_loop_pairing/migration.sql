-- Pairing a Fabric Loop server by a code instead of pasting its token and
-- the notification secret: the portal shows a one-use code, valid for ten
-- minutes, and the server sends it back with its address and a token it made
-- for the Loop alone. Only the code's sha256 is kept.
--
-- Hand-written rather than generated, so unrelated drift between the migration
-- history and schema.prisma does not ride along.
--
-- Tenancy: the same project and connection-owner RLS policy as
-- "project_remote_agent_server" (scripts/apply-rls-direct.ts), and the same
-- tenant-db registration (PROJECT_SCOPED_TABLES and PARENT_SCOPED_TABLES).
-- The public pairing route reads it with the application role, by code hash.

-- CreateTable
CREATE TABLE "project_loop_pairing" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'PRIVATE',
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "connectionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_loop_pairing_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_loop_pairing_scope_check" CHECK ("scope" IN ('PRIVATE', 'TEAM'))
);

-- CreateIndex
CREATE UNIQUE INDEX "project_loop_pairing_codeHash_key" ON "project_loop_pairing"("codeHash");
CREATE INDEX "project_loop_pairing_projectId_createdAt_idx" ON "project_loop_pairing"("projectId", "createdAt");
CREATE INDEX "project_loop_pairing_userId_idx" ON "project_loop_pairing"("userId");

-- AddForeignKey
ALTER TABLE "project_loop_pairing" ADD CONSTRAINT "project_loop_pairing_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row level security from the start, like "project_remote_agent_server": the
-- policies themselves come from scripts/apply-rls-direct.ts, and until they
-- are applied the table answers no tenant role at all rather than all of them.
ALTER TABLE "project_loop_pairing" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_loop_pairing" FORCE ROW LEVEL SECURITY;
