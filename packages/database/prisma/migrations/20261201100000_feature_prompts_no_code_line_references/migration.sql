-- Feature prompts describe outcomes, not code edits. Generated guidance must
-- not cite line numbers or tell the reader which file or line to change: code
-- moves and such references go stale, and the engineer's coding agent finds
-- the place to change on its own. The prompts name the functional area, the
-- required behaviour and the tests instead.
--
-- The source in `seed-prompts-only.ts` now says so, but the seed never
-- rewrites an existing SYSTEM prompt, so environments seeded with the earlier
-- wording need this patch.
--
-- Idempotent: each LIKE filter only matches rows that still hold the old
-- wording and do not hold the new one yet. Only SYSTEM-scoped prompts change;
-- org and user copies are left alone. A SYSTEM row an admin has already
-- edited away from the old wording is not matched and keeps its edit.

-- feature_clean_spec_generator: the main Feature Maturation prompt gets the
-- rule as its last bullet.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- Do not include working notes, scratch reasoning, or a changelog in the body — the substantive changes you make are reported separately in the change summary.',
  '- Do not include working notes, scratch reasoning, or a changelog in the body — the substantive changes you make are reported separately in the change summary.
- Describe outcomes, not code edits. Do not cite line numbers or tell the reader which file or line to change, even when the connected context shows them: code moves and such references go stale. Name the functional area or component affected, the required behaviour, and the tests that should prove it, and leave the implementation to the engineer or their coding agent.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_clean_spec_generator'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%- Do not include working notes, scratch reasoning, or a changelog in the body — the substantive changes you make are reported separately in the change summary.%'
  AND pv.content NOT LIKE '%Describe outcomes, not code edits.%';

-- feature_active_analysis: the code-reality field of a mismatch.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Code reality (no deep file detail unless essential):',
  'Code reality (name the functional area or component; no file paths or line numbers):'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_active_analysis'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Code reality (no deep file detail unless essential):%';

-- feature_sanity_check and feature_draft: the Dev Investigation Items rule.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Avoid deep file/hook/function names unless essential to justify feasibility/scope impact.',
  'Name the functional area or component, not files, hooks, functions or line numbers; state the behaviour to confirm and how to test it.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key IN ('feature_sanity_check', 'feature_draft')
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Avoid deep file/hook/function names unless essential to justify feasibility/scope impact.%';

-- feature_draft: the code-reality field of a mismatch.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Code reality (describe without deep file-level detail unless essential):',
  'Code reality (name the functional area or component; no file paths or line numbers):'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_draft'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Code reality (describe without deep file-level detail unless essential):%';

-- feature_draft: Proposed Implementation Tasks describe outcomes.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- Do not invent major system components; use TBD where needed.',
  '- Do not invent major system components; use TBD where needed.
- Describe each task by outcome, affected area and the tests that prove it; do not prescribe files or line edits.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_draft'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%- Do not invent major system components; use TBD where needed.%'
  AND pv.content NOT LIKE '%Describe each task by outcome, affected area%';

-- task_planner_template: the technical-details field lists areas, not files.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- **Files to Create/Modify:** [List specific files]',
  '- **Affected Areas:** [Components or modules involved; no file paths or line numbers]'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'task_planner_template'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%- **Files to Create/Modify:** [List specific files]%';

-- ROLLBACK (manual, only if needed): apply the inverse REPLACE to the same
-- rows.
