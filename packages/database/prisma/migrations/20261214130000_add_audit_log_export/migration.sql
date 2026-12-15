-- Audit-log export progress markers (SOC 2 CC7.2/CC7.3).
-- One row per audit_log_seal whose window has been fully streamed to Azure
-- Log Analytics by the opt-in audit-log-export schedule. A marker is written
-- only after every ingestion batch for its window was accepted, so absence
-- of a marker means the next run re-sends that window (at-least-once;
-- downstream dedups by the payload AuditId). See
-- packages/database/prisma/queries/audit-log-export-store.ts.
--
-- Platform table like audit_log_seal: no tenant columns and written only by
-- the exporter activity, so no RLS policy (the same exemption audit_log_seal
-- has — neither table is in scripts/apply-rls-direct.ts).

-- CreateTable
CREATE TABLE "audit_log_export" (
    "id" TEXT NOT NULL,
    "sealSequence" INTEGER NOT NULL,
    "exportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rowCount" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "audit_log_export_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_export_sealSequence_key" ON "audit_log_export"("sealSequence");

-- Append-only (WORM) guard for the export markers, mirroring
-- audit_log_seal_worm: a marker is a compliance record ("this sealed window
-- reached Log Analytics, with this content hash"), so it must never be
-- edited or silently deleted to make an unexported window look exported (or
-- vice versa).
--   * UPDATE is NEVER permitted (no legitimate in-place mutation exists).
--   * DELETE is blocked unless a caller explicitly opts in for a controlled,
--     itself-auditable purge by setting `SET LOCAL
--     app.audit_export_allow_delete = 'on'` in the SAME transaction.
-- Row-level BEFORE trigger so it binds every role including the table owner
-- and superusers (triggers, unlike RLS, are not bypassed by ownership).
-- The trigger is migration-owned SQL; Prisma does not model triggers.
CREATE OR REPLACE FUNCTION audit_log_export_prevent_tampering() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_log_export is append-only: UPDATE is not permitted';
  END IF;
  -- TG_OP = 'DELETE'
  IF current_setting('app.audit_export_allow_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log_export is append-only: DELETE is not permitted (set app.audit_export_allow_delete = ''on'' in-transaction to purge)';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_export_worm ON "audit_log_export";
CREATE TRIGGER audit_log_export_worm
  BEFORE UPDATE OR DELETE ON "audit_log_export"
  FOR EACH ROW EXECUTE FUNCTION audit_log_export_prevent_tampering();
