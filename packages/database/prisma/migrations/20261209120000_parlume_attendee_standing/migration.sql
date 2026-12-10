-- Parlume answers in front of two more kinds of meeting participant, for its
-- meeting checks only: someone with a valid pending invitation to the
-- project, and someone a project editor in the meeting allowed for one
-- session from the link in Parlume's departure notice.
--
-- `parlume_meeting_session."standingExceptions"`: the participants in the
-- meeting now whom Parlume answers in front of through one of those
-- exceptions, Teams participant id to `{ "key": standing key, "name":
-- printable display name at join }`. Rechecked every minute.
--
-- `parlume_attendee_allowance`: the single-use link a departure notice
-- carries, and the allowance it grants for the session Parlume rejoins with.
--
-- Existing rows: no session has an exception, and there is no allowance. No
-- backfill.
--
-- Hand-written rather than generated: `prisma migrate dev` carries unrelated
-- drift between the migration history and schema.prisma, which must not ride
-- along with this change.
--
-- Tenancy: the new table is organization-only (`org_only` in
-- scripts/apply-rls-direct.ts; ORG_ONLY_TABLES and PROJECT_SCOPED_TABLES in
-- src/tenant-db.ts). Its organizationId is NOT NULL and it has no owning user.

-- AlterTable
ALTER TABLE "parlume_meeting_session"
  ADD COLUMN "standingExceptions" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "parlume_attendee_allowance" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "blockedSessionId" TEXT NOT NULL,
  "sessionId" TEXT,
  "participantId" TEXT NOT NULL,
  "participantName" TEXT NOT NULL,
  "tokenDigest" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "grantedByUserId" TEXT,
  "grantedByName" TEXT,
  "grantedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "parlume_attendee_allowance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "parlume_attendee_allowance_blockedSessionId_fkey" FOREIGN KEY ("blockedSessionId")
    REFERENCES "parlume_meeting_session"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "parlume_attendee_allowance_sessionId_fkey" FOREIGN KEY ("sessionId")
    REFERENCES "parlume_meeting_session"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "parlume_attendee_allowance_tokenDigest_key" ON "parlume_attendee_allowance"("tokenDigest");
CREATE INDEX "parlume_attendee_allowance_sessionId_participantId_idx" ON "parlume_attendee_allowance"("sessionId", "participantId");
CREATE INDEX "parlume_attendee_allowance_blockedSessionId_idx" ON "parlume_attendee_allowance"("blockedSessionId");
CREATE INDEX "parlume_attendee_allowance_organizationId_idx" ON "parlume_attendee_allowance"("organizationId");
CREATE INDEX "parlume_attendee_allowance_projectId_idx" ON "parlume_attendee_allowance"("projectId");
