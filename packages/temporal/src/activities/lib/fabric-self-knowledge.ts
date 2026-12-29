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
	omitStockHint?: boolean;
}): Promise<string | null> {
	const { omitStockHint, ...promptInput } = input;
	const resolved = await resolveBoundPromptText({
		...promptInput,
		escape: false,
	});
	// Older installations have an insert-only SYSTEM prompt. Upgrade the
	// exact shipped text for this turn without rewriting custom bindings.
	const previous = "- Genie is the conversation for the organization.";
	const current = "- Stella is the workspace assistant.";
	const content = resolved.prompt?.version.content;
	const oldStock =
		input.agentKey === FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY &&
		content === input.fallbackBody.replace(current, previous);
	// A custom binding may carry instructions even on a general question.
	if (
		omitStockHint &&
		(!resolved.prompt || content === input.fallbackBody || oldStock)
	) {
		return null;
	}
	if (oldStock) {
		return resolved.text.replace(previous, current).trim();
	}
	return resolved.text.trim();
}

/**
 * The product hint for an assistant turn, or null when the feature is off.
 * `docsToolAvailable` is whether the turn was given `fabric_search_docs`:
 * without it the hint never names the tool.
 */
export async function resolveFabricSelfKnowledgeHint(
	input: BoundPromptScope & {
		docsToolAvailable: boolean;
		omitStockHint?: boolean;
	},
): Promise<string | null> {
	const { docsToolAvailable, omitStockHint, ...scope } = input;
	if (!(await selfKnowledgeEnabled(scope.organizationId))) {
		return null;
	}
	return resolveText({
		agentKey: FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
		fallbackBody: FABRIC_SELF_KNOWLEDGE_FALLBACK_BODY,
		variables: { docs_tool_available: docsToolAvailable },
		omitStockHint,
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
