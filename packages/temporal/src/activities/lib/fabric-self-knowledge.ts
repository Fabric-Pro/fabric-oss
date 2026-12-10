/**
 * What the assistant is told about Fabric itself, resolved for one turn.
 *
 * Two Prompt Library prompts (`@repo/utils/fabric-self-knowledge-prompt`):
 * the product hint both chat engines append to their system prompt, and the
 * intake rule the Orchestrator's clarity reviewer appends to its own. Both
 * sit behind FABRIC_SELF_KNOWLEDGE; off, each resolver returns null and the
 * caller's prompt is exactly what it was before.
 *
 * Neither resolver throws. A flag lookup that fails resolves to the env or
 * registry value, ON by default (`isFeatureEnabledOrDefault`), and a prompt
 * that cannot be read or rendered falls back to the seeded body
 * (`resolveBoundPromptText`). Resolved inside activities only, so no flag or
 * prompt read adds a command to any workflow's history.
 */

import { isFeatureEnabledOrDefault } from "@repo/database";
import {
	FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "@repo/utils/fabric-self-knowledge-prompt";
import { type BoundPromptScope, resolveBoundPromptText } from "./bound-prompt";

function selfKnowledgeEnabled(
	organizationId: string | undefined,
): Promise<boolean> {
	return isFeatureEnabledOrDefault("FABRIC_SELF_KNOWLEDGE", organizationId);
}

async function resolveText(input: {
	agentKey: string;
	fallbackBody: string;
	variables: Record<string, unknown>;
	scope: BoundPromptScope;
}): Promise<string> {
	const resolved = await resolveBoundPromptText({ ...input, escape: false });
	return resolved.text.trim();
}

/**
 * The product hint for an assistant turn, or null when the feature is off.
 * `docsToolAvailable` is whether the turn was given `fabric_search_docs`:
 * without it the hint never names the tool.
 */
export async function resolveFabricSelfKnowledgeHint(
	input: BoundPromptScope & { docsToolAvailable: boolean },
): Promise<string | null> {
	const { docsToolAvailable, ...scope } = input;
	if (!(await selfKnowledgeEnabled(scope.organizationId))) {
		return null;
	}
	return resolveText({
		agentKey: FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
		fallbackBody: FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY,
		variables: { docs_tool_available: docsToolAvailable },
		scope,
	});
}

/** The clarity reviewer's rule about "Fabric", or null when the feature is off. */
export async function resolveFabricSelfKnowledgeIntakeRule(
	scope: BoundPromptScope,
): Promise<string | null> {
	if (!(await selfKnowledgeEnabled(scope.organizationId))) {
		return null;
	}
	return resolveText({
		agentKey: FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
		fallbackBody: FABRIC_SELF_KNOWLEDGE_INTAKE_FALLBACK_BODY,
		variables: {},
		scope,
	});
}
