-- Reverts 20261201100000_feature_prompts_no_code_line_references.
--
-- The new "no file paths or line numbers" wording needs product review before
-- it rolls out, so the SYSTEM prompts go back to their earlier text. That
-- migration has already been applied on some environments and stays in the
-- history; this one applies the inverse REPLACE of each of its statements.
-- On an environment that runs both, the net effect is no change.
--
-- Idempotent: each LIKE filter only matches rows that still hold the new
-- wording. Only SYSTEM-scoped prompts change; org and user copies are left
-- alone, as before.

-- feature_clean_spec_generator: drop the added last bullet.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- Do not include working notes, scratch reasoning, or a changelog in the body — the substantive changes you make are reported separately in the change summary.
- Describe outcomes, not code edits. Do not cite line numbers or tell the reader which file or line to change, even when the connected context shows them: code moves and such references go stale. Name the functional area or component affected, the required behaviour, and the tests that should prove it, and leave the implementation to the engineer or their coding agent.',
  '- Do not include working notes, scratch reasoning, or a changelog in the body — the substantive changes you make are reported separately in the change summary.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_clean_spec_generator'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Describe outcomes, not code edits.%';

-- feature_active_analysis: the code-reality field of a mismatch.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Code reality (name the functional area or component; no file paths or line numbers):',
  'Code reality (no deep file detail unless essential):'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_active_analysis'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Code reality (name the functional area or component; no file paths or line numbers):%';

-- feature_sanity_check and feature_draft: the Dev Investigation Items rule.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Name the functional area or component, not files, hooks, functions or line numbers; state the behaviour to confirm and how to test it.',
  'Avoid deep file/hook/function names unless essential to justify feasibility/scope impact.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key IN ('feature_sanity_check', 'feature_draft')
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Name the functional area or component, not files, hooks, functions or line numbers; state the behaviour to confirm and how to test it.%';

-- feature_draft: the code-reality field of a mismatch.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  'Code reality (name the functional area or component; no file paths or line numbers):',
  'Code reality (describe without deep file-level detail unless essential):'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_draft'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Code reality (name the functional area or component; no file paths or line numbers):%';

-- feature_draft: drop the added Proposed Implementation Tasks bullet.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- Do not invent major system components; use TBD where needed.
- Describe each task by outcome, affected area and the tests that prove it; do not prescribe files or line edits.',
  '- Do not invent major system components; use TBD where needed.'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'feature_draft'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%Describe each task by outcome, affected area%';

-- task_planner_template: the technical-details field.
UPDATE "prompt_version" pv
SET content = REPLACE(
  pv.content,
  '- **Affected Areas:** [Components or modules involved; no file paths or line numbers]',
  '- **Files to Create/Modify:** [List specific files]'
)
FROM "prompt" p
WHERE pv."promptId" = p.id
  AND p.key = 'task_planner_template'
  AND p.scope = 'SYSTEM'
  AND pv.content LIKE '%- **Affected Areas:** [Components or modules involved; no file paths or line numbers]%';
