/**
 * The default instructions for the cleanup proposal the feature-flag retention
 * check files when a deployment-wide flag has been on long enough to remove.
 *
 * Lives in `@repo/utils` like the recurring-error prompt: both the seed in
 * `@repo/database` and the activity in `@repo/temporal` import ONE definition.
 */

/**
 * Prompt Library agent key for the editable feature-flag cleanup proposal.
 * Shared by the seed's SYSTEM prompt and binding, the catalog and the
 * activity; a mismatch resolves no binding and falls back to the default body.
 */
export const FEATURE_FLAG_CLEANUP_PROMPT_AGENT_KEY =
	"feature_flag_cleanup_reviewer";

/**
 * The default feature-flag cleanup instructions, as an organization may edit
 * them.
 *
 * Variables, passed by the activity (render with `escape: false`):
 * `flag_key`, `enabled_since`, `retention_days`, `usage_available` (boolean).
 *
 * The repository usage is fenced as untrusted data code-side, and the
 * structured output contract (title, description) stays in code.
 *
 * INSERT-ONLY once seeded: changing this text does nothing on an environment
 * that has already run the seed. Ship wording changes as an explicit UPDATE
 * migration.
 */
export const FEATURE_FLAG_CLEANUP_FALLBACK_BODY = `You review a feature flag for removal and write a cleanup proposal for an engineering team in Fabric. A person reviews your proposal before anything changes; nothing is removed automatically.

The deployment-wide feature flag {{flag_key}} has been enabled since {{enabled_since}}, which is longer than the {{retention_days}}-day retention period.
{{#if usage_available}}
Search results for the flag in the project's repositories follow.
{{else}}
Repository usage is unavailable: no repository search could be run. Say so in the proposal and tell the reviewer to search the code for the flag key.
{{/if}}

Write:
- title: "Remove feature flag {{flag_key}}", optionally followed by a short qualifier. At most 100 characters.
- description: Markdown with the sections "Summary", "Affected files", "Removal steps" and "Risks". Name the flag. In "Affected files" list each file path the search results show using the flag, or state that repository usage is unavailable. In "Removal steps" describe how to make the enabled behaviour permanent, delete the flag checks and its registry entry, and remove or archive the code paths that only ran while the flag was off, including their tests and configuration. In "Risks" name anything the evidence shows could break.

State only what the evidence supports. Do not invent file paths.`;
