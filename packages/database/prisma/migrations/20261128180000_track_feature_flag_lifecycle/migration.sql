BEGIN;

CREATE TABLE "feature_flag_lifecycle" (
  "key" TEXT NOT NULL,
  "enabledSince" TIMESTAMP(3),
  "doNotAutoRemove" BOOLEAN NOT NULL DEFAULT false,
  "exemptionClearedAt" TIMESTAMP(3),
  "cleanupPromptedAt" TIMESTAMP(3),
  CONSTRAINT "feature_flag_lifecycle_pkey" PRIMARY KEY ("key")
);

CREATE FUNCTION public.track_feature_flag_lifecycle() RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.feature_flag_lifecycle
    SET "enabledSince" = NULL, "cleanupPromptedAt" = NULL
    WHERE "key" = OLD."key";
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."enabled" = OLD."enabled" THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.feature_flag_lifecycle ("key", "enabledSince")
  VALUES (NEW."key", CASE WHEN NEW."enabled" THEN timezone('UTC', clock_timestamp()) END)
  ON CONFLICT ("key") DO UPDATE
  SET "enabledSince" = EXCLUDED."enabledSince", "cleanupPromptedAt" = NULL;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER track_feature_flag_lifecycle
AFTER INSERT OR UPDATE OF "enabled" OR DELETE ON public.feature_flag_override
FOR EACH ROW EXECUTE FUNCTION public.track_feature_flag_lifecycle();

-- The trigger lock spans this snapshot. Unknown history starts now.
INSERT INTO public.feature_flag_lifecycle ("key", "enabledSince")
SELECT "key", timezone('UTC', statement_timestamp())
FROM public.feature_flag_override WHERE "enabled";

COMMIT;
