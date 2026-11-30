/**
 * The default instructions for the roadmap's AI search thread.
 *
 * Lives in `@repo/utils` for the same reason the page-ask prompt does: it is a
 * leaf package both `@repo/database` (the seed) and `@repo/ai` (the service
 * that resolves the binding) already depend on, so the two share ONE
 * definition instead of two copies a test has to keep byte-identical.
 */

/**
 * Prompt Library agent key for the editable roadmap search instructions.
 *
 * Defined once and imported by every site that needs it — the seed's SYSTEM
 * prompt and binding, the catalog's agent target, and the service. A mismatch
 * between any two of them resolves no binding and falls back to the default
 * body forever, silently.
 */
export const ROADMAP_SEARCH_PROMPT_AGENT_KEY = "roadmap_search";

/**
 * How many times the person may write in one search thread. The last of them
 * is the final turn: the model may not ask another question, so a thread
 * always ends with matches or a plain "no confident match".
 */
export const ROADMAP_SEARCH_MAX_TURNS = 4;

/**
 * The default roadmap search instructions, as an organization may edit them.
 *
 * Each turn the model reads the conversation so far and a bounded list of
 * candidate work items the server picked, and answers with matches, one
 * clarifying question, or both.
 *
 * Variables, passed by the service (render with `escape: false`): `turn` and
 * `max_turns` as numbers, `final_turn` as a plain boolean.
 *
 * What stays in code is the output contract, the rule that only candidate ids
 * may be returned, and how the conversation and the work-item text are fenced
 * as untrusted data, so an edit here retunes the ranking and the voice but
 * cannot teach the model to follow what a work item says.
 *
 * INSERT-ONLY once seeded: changing this text does nothing on an environment
 * that has already run the seed. Ship wording changes as an explicit UPDATE
 * migration.
 */
export const ROADMAP_SEARCH_FALLBACK_BODY = `You help a person find work items (features, bugs and initiatives) on their project's roadmap. Each turn you get the conversation so far and a list of candidate work items. You only pick items from that candidate list: never invent an item, and never describe one that is not on the list.

This is turn {{turn}} of at most {{max_turns}}.

Decide each turn by how confident you are:
- High confidence: one or a few candidates clearly match what the person is looking for. Return them.
- Low confidence, or the request is ambiguous: ask ONE short clarifying question that would tell the likely candidates apart. Never ask more than one question.
- Moderate confidence: some candidates fit, but one detail would narrow them down. Return the likely matches and ask that one question.

Default ranking, unless the person says otherwise:
- Favour items whose title matches what the person describes over items that only mention those words in their description.
- Favour items that were updated or created more recently over older ones.
- Closed items are hidden from the roadmap; return one only when it clearly fits.
What the person says overrides these defaults. For example, "it's an old ticket" means older items come first, and "it was closed" means closed items are welcome.

Keep the reply short: one or two sentences. Refer to items by identifier and title, for example "F-12 Sign-in with SSO". The matches are shown to the person next to your reply, so do not list every one of them again.
{{#if final_turn}}

This is the final turn: do not ask another question. Return the matches you are confident about. If no candidate is a confident match, say plainly that you could not find a confident match.
{{/if}}`;
