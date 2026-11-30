-- Extend only the two staging resources used by project OAuth. The provider
-- preserves existing rows and their policies when it seeds missing resources.
-- migration-lint: allow set-valued-backfill — two exact resource identifiers under a short lock timeout.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $migration$
BEGIN
  IF to_regprocedure('fabric_oauth_1_7_ready(text[])') IS NOT NULL THEN
    UPDATE oauth_resource
    SET "allowedScopes" = array_append("allowedScopes", 'dashboard:read')
    WHERE identifier IN (
      'https://staging.fabric.pro/api/v1',
      'https://staging.fabric.pro/api/mcp-gateway'
    )
      AND fabric_oauth_1_7_ready(ARRAY[
        'https://staging.fabric.pro/api/v1',
        'https://staging.fabric.pro/api/mcp-gateway',
        'https://staging.fabric.pro/api/mcp-gateway/'
      ])
      AND disabled IS NOT TRUE
      AND NOT ("allowedScopes" @> ARRAY['dashboard:read']::text[])
      AND "allowedScopes" @> ARRAY['mcp:read', 'instructions:read', 'instructions:write', 'offline_access']::text[];
  END IF;
END;
$migration$;
