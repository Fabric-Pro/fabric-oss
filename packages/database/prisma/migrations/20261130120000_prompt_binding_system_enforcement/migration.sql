ALTER TABLE "prompt_binding"
ADD COLUMN "systemEnforced" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "prompt_binding"
ADD CONSTRAINT "prompt_binding_system_enforced_scope_check"
CHECK (NOT "systemEnforced" OR (
  "scope" = 'SYSTEM' AND "targetType" = 'AGENT' AND "isDefault" AND
  "userId" IS NULL AND "organizationId" IS NULL AND "projectId" IS NULL
)) NOT VALID;
