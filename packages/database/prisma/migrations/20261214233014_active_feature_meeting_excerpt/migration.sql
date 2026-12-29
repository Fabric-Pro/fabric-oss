-- One active feature per passage. Keep this predicate in sync with
-- TERMINAL_DRAFTING_STAGES. Keep this as one statement.
-- A failed concurrent
-- build must fail loudly on retry (see docs/database-promotion.md).
CREATE UNIQUE INDEX CONCURRENTLY "user_story_active_meeting_excerpt_unique"
ON "user_story" ("projectId", "meetingExcerptRef")
WHERE "meetingExcerptRef" IS NOT NULL
  AND "draftingStage" NOT IN ('DECLINED', 'CLOSED');
