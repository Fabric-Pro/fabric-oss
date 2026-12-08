-- Pre-investigation: the project's automatic-run threshold and a work item's
-- latest findings. Additive; existing rows take the default and NULL.
ALTER TABLE "project" ADD COLUMN "preInvestigateThreshold" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "user_story" ADD COLUMN "preInvestigation" JSONB;
