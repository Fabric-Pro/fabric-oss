-- Feature flag cleanup proposals: when the retention check marks a
-- deployment-wide flag due for cleanup, an AI review files one proposal in the
-- configured project's Proposal Inbox for a person to review.
--
-- Hand-written like the other feature-flag retention migrations so unrelated
-- drift between the migration history and schema.prisma does not ride along.

-- AlterEnum
-- Not referenced below: a value added by ALTER TYPE cannot be used in the
-- transaction that adds it.
ALTER TYPE "PendingBacklogProposalSource" ADD VALUE IF NOT EXISTS 'FEATURE_FLAG_CLEANUP';

-- AlterTable
ALTER TABLE "feature_flag_retention_policy"
  ADD COLUMN "cleanupProposalProjectId" TEXT;

-- migration-lint: allow unvalidated-constraint — the column was added above, so every row is NULL, and the table holds a single policy row.
ALTER TABLE "feature_flag_retention_policy"
  ADD CONSTRAINT "feature_flag_retention_policy_cleanupProposalProjectId_fkey"
  FOREIGN KEY ("cleanupProposalProjectId") REFERENCES "project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "feature_flag_lifecycle"
  ADD COLUMN "cleanupProposalId" TEXT;

-- A new enabled interval starts a new eligibility interval, so the proposal
-- link clears with the prompt it belongs to.
CREATE OR REPLACE FUNCTION public.track_feature_flag_lifecycle() RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.feature_flag_lifecycle
    SET "enabledSince" = NULL, "cleanupPromptedAt" = NULL, "cleanupProposalId" = NULL
    WHERE "key" = OLD."key";
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."enabled" = OLD."enabled" THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.feature_flag_lifecycle ("key", "enabledSince")
  VALUES (NEW."key", CASE WHEN NEW."enabled" THEN timezone('UTC', clock_timestamp()) END)
  ON CONFLICT ("key") DO UPDATE
  SET "enabledSince" = EXCLUDED."enabledSince", "cleanupPromptedAt" = NULL, "cleanupProposalId" = NULL;
  RETURN NULL;
END;
$function$;
