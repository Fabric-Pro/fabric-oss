-- The provider seeds new resources once. Extend only the stock organization API
-- policies installed by prior releases; never change tokens, grants or MCP resources.
-- migration-lint: allow set-valued-backfill — at most one enabled, canonical API audience per installed origin.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $migration$
DECLARE
  stock text[] := ARRAY['mcp:read', 'instructions:read', 'instructions:write',
                        'offline_access', 'repositories:read', 'memory:write', 'dashboard:read'];
  with_agents text[] := stock || ARRAY['agents:read', 'agents:execute', 'agents:schedule'];
BEGIN
  IF to_regprocedure('fabric_oauth_1_7_ready(text[])') IS NOT NULL THEN
    UPDATE oauth_resource
       SET "allowedScopes" = "allowedScopes" || ARRAY['time:export:self', 'time:report:read', 'time:report:export',
                                          'time:queries:write', 'time:access:request']
     WHERE identifier ~ '^https?://[^/?#]+/api/v1$'
       AND disabled IS NOT TRUE
       AND fabric_oauth_1_7_ready(ARRAY[
         regexp_replace(identifier, '/api/v1$', '/api/mcp-gateway'),
         regexp_replace(identifier, '/api/v1$', '/api/mcp-gateway/'),
         identifier
       ])
       AND (("allowedScopes" @> stock AND "allowedScopes" <@ stock)
         OR ("allowedScopes" @> with_agents AND "allowedScopes" <@ with_agents));
  END IF;
END;
$migration$;
