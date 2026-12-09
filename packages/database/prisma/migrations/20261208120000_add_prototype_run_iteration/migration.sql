-- A new version of a prototype page from its comments (Fizzy #2611).
--
-- Three nullable columns on prototype_run, so the ADD COLUMNs are
-- metadata-only changes with no rewrite. All null on a first generation.
--   * baseFrameId — the page the run makes the next version of.
--   * mode        — "edit" (change the current page) or "rebuild" (from the feature).
--   * feedback    — the comments the version is built from, snapshotted at request time.

-- AlterTable
ALTER TABLE "prototype_run" ADD COLUMN     "baseFrameId" TEXT,
ADD COLUMN     "feedback" JSONB,
ADD COLUMN     "mode" TEXT;
