-- Pre-investigation: a switch for the automatic run, kept apart from the threshold
ALTER TABLE "project" ADD COLUMN "preInvestigateAuto" BOOLEAN NOT NULL DEFAULT true;
