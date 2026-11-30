BEGIN;

ALTER TABLE public.organization_feature_flag_override
ADD COLUMN "enabledSince" TIMESTAMP(3);

CREATE FUNCTION public.track_org_feature_flag_lifecycle() RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NOT NEW."enabled" THEN
    NEW."enabledSince" := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW."enabledSince" := timezone('UTC', clock_timestamp());
  ELSIF NOT OLD."enabled" THEN
    NEW."enabledSince" := timezone('UTC', clock_timestamp());
  ELSE
    NEW."enabledSince" := OLD."enabledSince";
  END IF;
  RETURN NEW;
END;
$function$;

-- Unknown existing intervals start at observation while the table lock is held.
UPDATE public.organization_feature_flag_override
SET "enabledSince" = timezone('UTC', statement_timestamp())
WHERE "enabled";

CREATE TRIGGER track_org_feature_flag_lifecycle
BEFORE INSERT OR UPDATE OF "enabled" ON public.organization_feature_flag_override
FOR EACH ROW EXECUTE FUNCTION public.track_org_feature_flag_lifecycle();

COMMIT;
