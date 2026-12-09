-- Hand-written constraints and partial unique indexes whose shape Prisma
-- cannot express, asserted against a database built from the migration chain.
--
-- schema.prisma documents each constraint because Prisma cannot represent all
-- of their shapes. For @ignore'd relations, `prisma migrate dev` keeps them but
-- compares neither MATCH FULL nor
-- an ON DELETE SET NULL column list. Editing one of those relation lines
-- makes `migrate dev` recreate the constraint without them, and Postgres
-- accepts that DDL silently: a lost column list only surfaces when a delete
-- tries to null a NOT NULL column. The drift check cannot see it either,
-- because the regenerated migration and the schema then agree.
--
-- Run by the `Migration drift` job in .github/workflows/unit-tests.yml.
-- Locally, against a database migrated with `prisma migrate deploy`:
--   npx prisma db execute --file ./scripts/assert-handwritten-constraints.sql
DO $$
DECLARE
  expected CONSTANT text[][] := ARRAY[
    ['project_context_conversation_bundle_owner_fkey', 'MATCH FULL'],
    ['project_context_conversation_claim_owner_fkey', 'MATCH FULL'],
    ['publishing_topic_working_draft_source_draft_fkey', 'ON DELETE SET NULL ("sourceDraftId")'],
    ['project_overview_recommendation_target_item_fkey', 'FOREIGN KEY ("targetItemId", "projectId") REFERENCES project_overview_item(id, "projectId") ON UPDATE CASCADE ON DELETE SET NULL ("targetItemId")'],
    ['parlume_meeting_session_agent_selection', 'CHECK'],
    ['feature_flag_retention_policy_singleton', 'CHECK'],
    ['feature_flag_retention_policy_days', 'CHECK'],
    ['feature_defaults_installation_singleton', 'CHECK'],
    ['feature_defaults_installation_generation', 'CHECK']
  ];
  definition text;
BEGIN
  FOR i IN 1 .. array_length(expected, 1) LOOP
    SELECT pg_get_constraintdef(oid) INTO definition
      FROM pg_constraint
     WHERE conname = expected[i][1];
    IF definition IS NULL THEN
      RAISE EXCEPTION 'constraint % is missing', expected[i][1];
    END IF;
    IF position(expected[i][2] IN definition) = 0 THEN
      RAISE EXCEPTION 'constraint % lost %: %', expected[i][1], expected[i][2], definition;
    END IF;
  END LOOP;
END $$;

-- Partial unique indexes are not constraints, so pg_constraint never lists
-- them, and Prisma reads neither the predicate nor, for a partial index, the
-- index at all: dropping or rewriting one is invisible to the drift check.
-- Each must exist, be unique, cover the expected columns and keep its WHERE
-- predicate, compared as Postgres prints it (pg_get_expr).
DO $$
DECLARE
  expected CONSTANT text[][] := ARRAY[
    ['project_overview_refresh_run_one_running', 'project_overview_refresh_run', '("projectId")', '(status = ''RUNNING''::text)'],
    ['project_overview_recommendation_pending_identity', 'project_overview_recommendation', '("projectId", "identityKey")', '(status = ''PENDING''::text)'],
    ['project_overview_recommendation_pending_target', 'project_overview_recommendation', '("targetItemId")', '(status = ''PENDING''::text)']
  ];
  idx record;
BEGIN
  FOR i IN 1 .. array_length(expected, 1) LOOP
    SELECT ix.indisunique AS is_unique,
           t.relname::text AS table_name,
           pg_get_indexdef(ix.indexrelid) AS definition,
           pg_get_expr(ix.indpred, ix.indrelid) AS predicate
      INTO idx
      FROM pg_index ix
      JOIN pg_class c ON c.oid = ix.indexrelid
      JOIN pg_class t ON t.oid = ix.indrelid
     WHERE c.relname = expected[i][1];
    IF NOT FOUND THEN
      RAISE EXCEPTION 'index % is missing', expected[i][1];
    END IF;
    IF NOT idx.is_unique THEN
      RAISE EXCEPTION 'index % is no longer unique: %', expected[i][1], idx.definition;
    END IF;
    IF idx.table_name <> expected[i][2] THEN
      RAISE EXCEPTION 'index % is on % instead of %', expected[i][1], idx.table_name, expected[i][2];
    END IF;
    IF position(expected[i][3] IN idx.definition) = 0 THEN
      RAISE EXCEPTION 'index % lost its columns %: %', expected[i][1], expected[i][3], idx.definition;
    END IF;
    IF idx.predicate IS DISTINCT FROM expected[i][4] THEN
      RAISE EXCEPTION 'index % lost its predicate % (now %)', expected[i][1], expected[i][4], idx.predicate;
    END IF;
  END LOOP;
END $$;
