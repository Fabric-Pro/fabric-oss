-- Parlume transcript lifecycle controls.
--
-- `organization_parlume_settings."transcriptRetentionDays"`: how many days a
-- meeting's transcript is kept, 1 to 90 (checked by the settings procedure).
-- The default keeps the 90 days every organization has had so far.
--
-- `parlume_meeting_session."deletionPending"`: the copies outside the
-- database that a member's delete could not confirm were removed. Empty for
-- every existing row: no earlier delete recorded what it could not remove.
--
-- Rolling deploy: both columns have defaults, so the previous app version
-- writes rows without them and reads none of them.
ALTER TABLE "organization_parlume_settings"
  ADD COLUMN "transcriptRetentionDays" INTEGER NOT NULL DEFAULT 90;

ALTER TABLE "parlume_meeting_session"
  ADD COLUMN "deletionPending" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
