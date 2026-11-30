-- Meeting suggestions name their meeting, and a run says when the member's
-- calendar could not be read.
--
-- time_suggestion_evidence.linkedMeetingId: the project's linked Teams series
-- a meeting belongs to. The list shows that series' subject, which project
-- members can already read, at display time. The calendar's own subject is
-- never stored. Null for every other kind of evidence and for evidence
-- collected before this migration.
--
-- time_suggestion_run.calendarUnavailable: the run went on without the
-- member's calendar meetings because their own Microsoft 365 calendar could
-- not be read.
--
-- Additive and idempotent: a nullable column and a column with a constant
-- default, neither of which rewrites the table. No backfill.
ALTER TABLE "time_suggestion_evidence" ADD COLUMN IF NOT EXISTS "linkedMeetingId" TEXT;

ALTER TABLE "time_suggestion_run" ADD COLUMN IF NOT EXISTS "calendarUnavailable" BOOLEAN NOT NULL DEFAULT false;
