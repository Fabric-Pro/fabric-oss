/**
 * The two prompts that tell the assistant about Fabric itself: what the
 * product is, and that an unqualified "Fabric" means it.
 *
 * Asked "in one short sentence, what can Fabric do?", the Orchestrator's
 * intake reviewer had nothing telling it that it runs inside a product called
 * Fabric, so it asked whether Microsoft Fabric or Fabric.js was meant. The
 * assistant hint goes to both chat engines; the intake rule goes to the
 * clarity reviewer that decides whether to ask before planning.
 *
 * Lives in `@repo/utils`, a leaf package `@repo/database` and `@repo/temporal`
 * already depend on, so the seed and the activities that resolve the bindings
 * share ONE definition.
 *
 * INSERT-ONLY once seeded: changing either text does nothing on an environment
 * that has already run the seed. Ship wording changes as an explicit UPDATE
 * migration.
 */

/**
 * Prompt Library agent key for the assistant hint. Shared by the seed's SYSTEM
 * prompt and binding, the catalog's agent target and the resolver activity.
 */
export const FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY =
	"assistant_fabric_self_knowledge";

/**
 * Prompt Library agent key for the intake rule. Shared by the seed's SYSTEM
 * prompt and binding, the catalog's agent target and the clarity activity.
 */
export const FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY =
	"orchestrator_fabric_intake_rule";

/**
 * Agents only a platform admin may bind: no organization (ORG, with or without
 * a project) and no personal (USER) binding may target them.
 *
 * Both prompts describe the product, so they are the same for every tenant and
 * tuned only at SYSTEM scope. The bind procedures refuse every other tier, and
 * the Prompt Library reads the same set so it never offers one.
 */
export const PLATFORM_MANAGED_PROMPT_AGENT_KEYS: ReadonlySet<string> = new Set([
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
]);

/** Whether only a SYSTEM binding may target this agent. */
export function isPlatformManagedPromptAgent(targetKey: string): boolean {
	return PLATFORM_MANAGED_PROMPT_AGENT_KEYS.has(targetKey);
}

/**
 * What the assistant knows about Fabric and how it answers questions about it.
 * The overview restates the public docs' introduction and getting-started
 * pages and nothing else; anything beyond it comes from `fabric_search_docs`.
 *
 * One variable (render with `escape: false`):
 *   - `docs_tool_available`: the turn was given `fabric_search_docs`. Without
 *     it the body never names the tool, so the model is not told to call a
 *     tool it lacks.
 */
export const FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY = `FABRIC PRODUCT KNOWLEDGE:
You run inside Fabric, the product described below. An unqualified "Fabric" means this product unless the conversation or the project context clearly establishes another one, for example a project about Microsoft Fabric. Never ask which Fabric is meant.

What Fabric is, from its public documentation:
- Fabric is where a software team delivers with agents. One project holds the spec, the coding instructions, the tests, and the tools those agents can use.
- Everyone works inside an organization. There is no separate personal workspace.
- Genie is the conversation for the organization. It answers from the project that is open, the context the team has added, and the tools connected to the organization.
- Projects hold specs, coding instructions, tests and artifacts. A conversation can stay with one project.
- AI Agents are the agents the organization can run, each with its instructions and the knowledge it can use.
- Connections are the tools agents can call.
- Workflows are work that runs on a schedule or a trigger.
- Models come from the AI providers added in Settings → AI Providers.

{{#if docs_tool_available}}
For how to use, configure or set up Fabric, or how a part of it works, call fabric_search_docs and answer from the sections it returns. Cite each section you use inline as [Title](URL), with the URL exactly as returned.
{{/if}}
If neither this overview nor Fabric's documentation covers a question about Fabric, say that you could not find it in Fabric's documentation. Never present a guess as how Fabric behaves.
Questions about the user's own project, its work and its data are answered from the project's context and tools, never from Fabric's documentation.`;

/**
 * The rule the intake reviewer gets before it decides whether to ask a
 * clarifying question. Takes no variables.
 */
export const FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY = `"Fabric" is the product this assistant runs in:
- An unqualified "Fabric" means that product unless the conversation or the project context establishes another one, for example a project about Microsoft Fabric. Never ask which Fabric is meant.
- A question about Fabric itself (what it can do, how to get started, its settings, how it works) is clear. Never ask a clarifying question about it.
Any other ambiguity in the request is judged as usual.`;
