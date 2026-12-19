-- An expired membership can be renewed in place and a trashed project restored.
-- Stamp consent with both membership incarnations and the project's incarnation.
ALTER TABLE "project" ADD COLUMN "timeSharingEpoch" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "project_member" ADD COLUMN "timeSharingEpoch" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "organization" ADD COLUMN "timeSharingEpoch" INTEGER NOT NULL DEFAULT 0;
CREATE FUNCTION advance_org_time_sharing_epoch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."timeSharingEpoch" := OLD."timeSharingEpoch" +
    CASE WHEN OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL THEN 1 ELSE 0 END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER org_time_sharing_epoch BEFORE UPDATE OF "deletedAt", "timeSharingEpoch"
ON "organization" FOR EACH ROW EXECUTE FUNCTION advance_org_time_sharing_epoch();

CREATE FUNCTION advance_project_time_sharing_epoch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
     OR (OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL) THEN
    NEW."timeSharingEpoch" := OLD."timeSharingEpoch" + 1;
  ELSE
    NEW."timeSharingEpoch" := OLD."timeSharingEpoch";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_time_sharing_epoch BEFORE UPDATE OF "deletedAt", "organizationId", "timeSharingEpoch"
ON "project" FOR EACH ROW EXECUTE FUNCTION advance_project_time_sharing_epoch();

CREATE FUNCTION advance_member_time_sharing_epoch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."acceptedAt" IS DISTINCT FROM OLD."acceptedAt"
     OR (OLD."expiresAt" <= timezone('UTC',statement_timestamp()) AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt") THEN
    NEW."timeSharingEpoch" := OLD."timeSharingEpoch" + 1;
  ELSE
    NEW."timeSharingEpoch" := OLD."timeSharingEpoch";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER member_time_sharing_epoch BEFORE UPDATE OF "userId", "projectId", "acceptedAt", "expiresAt", "timeSharingEpoch"
ON "project_member" FOR EACH ROW EXECUTE FUNCTION advance_member_time_sharing_epoch();

CREATE TABLE "time_tracking_peer_access" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "orgEpoch" INTEGER NOT NULL,
  "ownerOrgMemberId" TEXT NOT NULL REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "viewerOrgMemberId" TEXT NOT NULL REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerMemberId" TEXT NOT NULL REFERENCES "project_member"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "viewerMemberId" TEXT NOT NULL REFERENCES "project_member"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "projectEpoch" INTEGER NOT NULL, "ownerEpoch" INTEGER NOT NULL, "viewerEpoch" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "fromDate" DATE, "allowExport" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "peer_time_distinct_members" CHECK ("ownerMemberId" <> "viewerMemberId"),
  CONSTRAINT "peer_time_valid_state" CHECK (
    ("status" = 'pending' AND "fromDate" IS NULL AND NOT "allowExport")
    OR ("status" = 'approved' AND "fromDate" IS NOT NULL)),
  CONSTRAINT "peer_time_access_pair_key" UNIQUE ("ownerMemberId", "viewerMemberId", "orgEpoch", "projectEpoch", "ownerEpoch", "viewerEpoch")
);
CREATE INDEX "peer_time_access_org_project_idx" ON "time_tracking_peer_access" ("organizationId","projectId");
CREATE INDEX "peer_time_access_viewer_idx" ON "time_tracking_peer_access" ("viewerMemberId");

CREATE INDEX "peer_time_access_org_owner_idx" ON "time_tracking_peer_access" ("ownerOrgMemberId");
CREATE INDEX "peer_time_access_org_viewer_idx" ON "time_tracking_peer_access" ("viewerOrgMemberId");

-- No tenant connection sees this table until the matching participant policies are applied.
ALTER TABLE "time_tracking_peer_access" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_tracking_peer_access" FORCE ROW LEVEL SECURITY;

-- Changing participants is never a consent decision. A fresh request has a new id.
CREATE FUNCTION check_peer_time_access_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' OR NEW.status <> 'approved'
    OR (to_jsonb(OLD) - ARRAY['status','allowExport','fromDate'])
       IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status','allowExport','fromDate']) THEN
    RAISE EXCEPTION 'Invalid time access transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER peer_time_access_decision BEFORE UPDATE ON "time_tracking_peer_access"
FOR EACH ROW EXECUTE FUNCTION check_peer_time_access_transition();
