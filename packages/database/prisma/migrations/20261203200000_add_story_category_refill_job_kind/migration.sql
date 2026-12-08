-- AlterEnum
-- A person-started AI refill of a project's work item categories over its
-- existing items, tracked as a background job so the Job Hub and the
-- Categories card can show its progress and result.
--
-- Kept in its own migration, mirroring 20260923120000_add_pm_story_sync_job_kind:
-- a value added by ALTER TYPE cannot be referenced in the transaction that adds
-- it. IF NOT EXISTS makes recovery from a partially applied deployment
-- idempotent.
ALTER TYPE "BackgroundJobKind" ADD VALUE IF NOT EXISTS 'STORY_CATEGORY_REFILL';
