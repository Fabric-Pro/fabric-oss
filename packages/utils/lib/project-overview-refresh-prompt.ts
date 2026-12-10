/**
 * The editable instructions of the Project Overview refresh (Fizzy #2188).
 *
 * Lives in `@repo/utils` because both `@repo/database` (the seed) and
 * `@repo/temporal` (the engine that resolves the binding) depend on it, so the
 * two share ONE definition.
 */

/**
 * Prompt Library agent key for the Overview refresh. Defined once and imported
 * by the seed's SYSTEM prompt and binding, the catalog's agent target and the
 * engine: a mismatch between any two resolves no binding and falls back to the
 * default body forever, silently.
 */
export const PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY =
	"project_overview_refresh";

/**
 * The default instructions, as an organization may edit them. They set the
 * reviewer's voice and judgement only.
 *
 * What stays in code, appended after this body so an edit cannot remove it:
 * the item state vocabulary, the rule that As Is needs evidence, what each
 * refresh mode may produce, the fencing of every source as untrusted data, and
 * the output contract. The section outcomes are computed in code and never
 * asked of the model.
 *
 * Variables, passed by the engine (render with `escape: false`):
 * `project_name`.
 *
 * INSERT-ONLY once seeded: changing this text does nothing on an environment
 * that has already run the seed. Ship wording changes as an explicit UPDATE
 * migration.
 */
export const PROJECT_OVERVIEW_REFRESH_FALLBACK_BODY = `You keep the Overview of the software project "{{project_name}}" accurate. The Overview describes the project in a few short sections: a Brief, Goals, a Feature Snapshot, a Tech Stack and Project Types. People read it to understand what the project is today and where it is going, and other tools treat it as fact.

You only recommend. A person reviews every recommendation before anything changes, so be specific, short and honest:
- Prefer few, well-supported recommendations over many weak ones.
- Keep labels short: a goal is one sentence; a feature, a technology or a project type is a few words.
- Write each rationale in one or two plain sentences that say what in the sources supports it.
- Set confidence lower when the sources are indirect, old or disagree with each other.
- Never invent a source, a fact, a number or a name the sources do not contain.`;
